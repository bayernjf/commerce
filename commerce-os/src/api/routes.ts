import type { Hono, Context } from 'hono';
import { CommerceError, errorBody, httpStatusFor, type CommerceErrorCode } from '../util/errors.js';
import type { CommerceServices } from '../services.js';
import type { AlertKind, AlertReporter } from '../observability/alerts.js';
import { issueCartToken, verifyCartToken } from '../storefront/cart-token.js';
import { authorizeServiceCredential, verifyServiceCredential } from '../auth/service-identity.js';
import { clientAddress, createFixedWindowLimiter } from './rate-limit.js';
import { ContentRoiReadModel } from '../content/content-roi.js';
import {
  collectAndRecordMetrics,
  getMetricsAdapter,
  listMetricsAdapters,
  type RpaRowTarget,
} from '../content/metrics-adapter.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCopy, platformForChannel, type PlatformId } from '../content/compliance.js';

/** Anonymous cart creation: 20 carts per minute per client address. */
export const CART_CREATE_RATE_LIMIT = { limit: 20, windowMs: 60_000 } as const;

/** Map a retryable dependency error to its alert kind. */
const ALERT_BY_CODE: Partial<Record<CommerceErrorCode, AlertKind>> = {
  DECISION_UNAVAILABLE: 'decision_unavailable',
  CONTENT_UNAVAILABLE: 'content_unavailable',
  CHANNEL_UNAVAILABLE: 'channel_unavailable',
};

/**
 * HTTP routes v1. All business routes are under /api/v1 and require a
 * service-identity credential when a verify key is configured.
 */
export function registerHttpRoutes(
  app: Hono,
  deps: {
    serviceIdentityVerifyKey?: string;
    storefrontCartSecret?: string;
    webhookSecrets?: Record<string, string>;
    services: CommerceServices;
    reporter?: AlertReporter;
  },
): void {
  const { services } = deps;
  // Single-process limiter: see src/api/rate-limit.ts for the multi-instance
  // caveat. Keyed by client address + method/path so other routes are unaffected.
  const cartCreateLimiter = createFixedWindowLimiter(CART_CREATE_RATE_LIMIT);

  // ---- Storefront: public read + cart token (separate from ops Bearer) ---
  // Registered before the ops Bearer middleware so catalog and webhook stay
  // public and cart sessions use the `Cart <token>` scheme, never Bearer.
  const cartGuard = async (c: Context, next: () => Promise<void>) => {
    const cartId = c.req.param('id') ?? '';
    const secret = deps.storefrontCartSecret ?? '';
    const match = /^Cart ([a-f0-9]+)$/i.exec(c.req.header('Authorization') ?? '');
    if (!secret || !match || !verifyCartToken(cartId, match[1] ?? '', secret)) {
      return c.json(
        { error: { code: 'UNAUTHORIZED', message: 'missing or invalid cart token', retryable: false } },
        401 as const,
      );
    }
    await next();
  };
  app.use('/api/v1/storefront/carts/:id', cartGuard);
  app.use('/api/v1/storefront/carts/:id/*', cartGuard);

  app.get('/api/v1/storefront/catalog', async (c) => c.json({ catalog: await services.storefrontCatalog.listCatalog() }));
  app.get('/api/v1/storefront/catalog/:id', async (c) => c.json({ item: await services.storefrontCatalog.getCatalogItem(c.req.param('id')) }));

  app.post('/api/v1/storefront/carts', async (c) => {
    const verdict = cartCreateLimiter.consume(`${clientAddress(c)}|POST ${c.req.path}`);
    if (!verdict.allowed) {
      return c.json(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'cart creation rate limit exceeded, retry later',
            retryable: true,
          },
        },
        429,
        { 'Retry-After': String(verdict.retryAfterSeconds) },
      );
    }
    const cart = await services.storefrontCarts.createCart({ merchantId: 'mer_owner' });
    const token = deps.storefrontCartSecret ? issueCartToken(cart.id, deps.storefrontCartSecret) : undefined;
    return c.json({ cart, ...(token ? { cartToken: token } : {}) }, 201);
  });
  app.get('/api/v1/storefront/carts/:id', async (c) => {
    const cart = await services.storefrontCarts.getCart(c.req.param('id'));
    const items = await services.storefrontCarts.listItems(cart.id);
    return c.json({ cart, items });
  });
  app.post('/api/v1/storefront/carts/:id/items', async (c) => {
    const body = (await c.req.json()) as { productId: string; skuId: string; qty: number };
    const items = await services.storefrontCarts.addItem(c.req.param('id'), body);
    return c.json({ items }, 201);
  });
  app.post('/api/v1/storefront/carts/:id/checkout', async (c) => {
    const body = (await c.req.json()) as { provider?: string };
    const checkout = await services.storefrontCheckouts.checkout(c.req.param('id'), body.provider ?? 'fake');
    return c.json({ checkout }, 201);
  });

  // Order status + refunds for the shopper, guarded by the cart token
  // (storefront orders carry external ref sf-{cartId}).
  app.get('/api/v1/storefront/carts/:id/order', async (c) => {
    const order = await services.orders.getOrderByExternalId('storefront', `sf-${c.req.param('id')}`);
    return c.json({ order });
  });
  app.get('/api/v1/storefront/carts/:id/refunds', async (c) => {
    const order = await services.orders.getOrderByExternalId('storefront', `sf-${c.req.param('id')}`);
    const refunds = await services.aftersales.listRefundsForOrder(order.id);
    return c.json({ refunds });
  });
  app.post('/api/v1/storefront/carts/:id/refunds', async (c) => {
    const body = (await c.req.json()) as { reason: string; orderItemId: string; qty?: number };
    if (!body.reason?.trim()) throw new CommerceError('VALIDATION_FAILED', 'refund.reason is required');
    if (!body.orderItemId?.trim()) throw new CommerceError('VALIDATION_FAILED', 'orderItemId is required');
    const order = await services.orders.getOrderByExternalId('storefront', `sf-${c.req.param('id')}`);
    const refund = await services.aftersales.requestRefund(order.id, {
      lines: [{ orderItemId: body.orderItemId, ...(body.qty ? { qty: body.qty } : {}) }],
      reason: body.reason,
    });
    const status = (refund.status === 'awaiting_approval' ? 423 : 201) as 423 | 201;
    return c.json({ refund }, status);
  });

  app.post('/api/v1/storefront/webhooks/:provider', async (c) => {
    const provider = c.req.param('provider');
    const secret = deps.webhookSecrets?.[provider];
    if (!secret) {
      throw new CommerceError('CREDENTIAL_MISSING', `webhook secret not configured for '${provider}'`, false, { provider });
    }
    // The HMAC covers the exact request bytes, so the signature travels in the
    // x-signature header rather than inside the signed body (P2-3). The body
    // is parsed only after verification, inside the service.
    const rawBody = await c.req.text();
    const signature = c.req.header('x-signature') ?? '';
    const result = await services.storefrontWebhooks.handleDelivery({ provider, secret, signature, rawBody });
    return c.json({ result });
  });

  // Map an ops /api/v1 request to its resource:action scope. The resource is
  // the third path segment (products/orders/refunds/...); GET is read, every
  // other method is write. Storefront routes are registered earlier and never
  // reach this guard.
  const scopeForRequest = (method: string, path: string): string | null => {
    const segments = path.split('/').filter(Boolean);
    const resource = segments[2];
    if (segments[0] !== 'api' || segments[1] !== 'v1' || !resource) return null;
    const action = method === 'GET' ? 'read' : 'write';
    return `commerce-os:${resource}:${action}`;
  };

  const verifyKey = deps.serviceIdentityVerifyKey;
  if (verifyKey) {
    app.use('/api/v1/*', async (c, next) => {
      const header = c.req.header('Authorization') ?? '';
      if (header.startsWith('Bearer ')) {
        const presented = header.slice(7);
        const claims = verifyServiceCredential(verifyKey, presented);
        const scope = scopeForRequest(c.req.method, c.req.path);
        if (
          claims &&
          scope &&
          authorizeServiceCredential(claims, 'commerce-os', scope, Math.floor(Date.now() / 1000))
        ) {
          await next();
          return;
        }
      }
      return c.json({ error: { code: 'UNAUTHORIZED', message: 'missing or invalid bearer token', retryable: false } }, 401 as const);
    });
  }

  // ---- Storefront checkout decisions (ops Bearer; D3 approval resumes) ---
  app.post('/api/v1/storefront/checkouts/:decisionId/approve', async (c) => {
    const body = (await c.req.json()) as { approver: string; comment?: string };
    if (!body.approver?.trim()) throw new CommerceError('VALIDATION_FAILED', 'approver is required');
    const checkout = await services.storefrontCheckouts.approveCheckout(c.req.param('decisionId'), body.approver, body.comment);
    return c.json({ checkout });
  });
  app.post('/api/v1/storefront/checkouts/:decisionId/reject', async (c) => {
    const body = (await c.req.json()) as { approver: string; comment?: string };
    if (!body.approver?.trim()) throw new CommerceError('VALIDATION_FAILED', 'approver is required');
    const result = await services.storefrontCheckouts.rejectCheckout(c.req.param('decisionId'), body.approver, body.comment);
    return c.json({ result });
  });

  app.onError((err, c) => {
    if (err instanceof CommerceError) {
      const status = httpStatusFor(err.code);
      const alertKind = ALERT_BY_CODE[err.code];
      if (status === 503 && alertKind) {
        deps.reporter?.report(alertKind, 'warning', err.message, { code: err.code });
      }
      return c.json({ error: errorBody(err) }, status as 400 | 401 | 404 | 409 | 422 | 423 | 429 | 501 | 502 | 503);
    }
    // Unknown exceptions must not echo their text to the client (Tier0 review
    // 2026-10-30 H2): driver/table details leak through err.message. The
    // original error goes to the server-side alert log only; the response is
    // a generic ProblemDetails (RFC 9457) body. CommerceError bodies above
    // are intentional API errors and keep their existing shape.
    deps.reporter?.report('process_fatal', 'critical', `unhandled error: ${(err as Error).message}`);
    return c.json(
      {
        type: 'about:blank',
        title: 'Internal Server Error',
        status: 500,
        detail: 'internal error',
        instance: c.req.path,
      },
      500,
    );
  });

  // ---- Channel accounts ------------------------------------------------
  app.post('/api/v1/channel-accounts', async (c) => {
    const body = (await c.req.json()) as { channel: string; displayName: string; credentialRef?: string; status?: 'active' | 'disabled' };
    const account = await services.accounts.create(body);
    return c.json({ account }, 201);
  });
  app.get('/api/v1/channel-accounts', async (c) => c.json({ accounts: await services.accounts.list() }));

  // ---- Categories ------------------------------------------------------
  app.post('/api/v1/categories', async (c) => {
    const body = (await c.req.json()) as { name: string; channel?: string; parentId?: string; attributes?: string[] };
    const category = await services.products.createCategory(body);
    return c.json({ category }, 201);
  });
  app.get('/api/v1/categories', async (c) => c.json({ categories: await services.products.listCategories() }));

  // ---- Products --------------------------------------------------------
  app.post('/api/v1/products', async (c) => {
    const body = await c.req.json();
    const product = await services.products.createProduct(body);
    return c.json({ product }, 201);
  });
  app.get('/api/v1/products', async (c) => c.json({ products: await services.products.listProducts() }));
  app.get('/api/v1/products/:id', async (c) => c.json({ product: await services.products.getProduct(c.req.param('id')) }));

  // ---- Orders ----------------------------------------------------------
  app.post('/api/v1/orders/import', async (c) => {
    const body = (await c.req.json()) as { channelAccountId: string; since?: string };
    if (!body.channelAccountId) throw new CommerceError('VALIDATION_FAILED', 'channelAccountId is required');
    const result = await services.orders.importFromChannel(body.channelAccountId, body.since);
    return c.json({ result }, 201);
  });
  app.get('/api/v1/orders', async (c) => c.json({ orders: await services.orders.listOrders() }));
  app.get('/api/v1/orders/:id', async (c) => c.json({ order: await services.orders.getOrder(c.req.param('id')) }));

  // ---- Inventory (manual, M3 placeholder) ------------------------------
  app.post('/api/v1/inventory', async (c) => {
    const body = (await c.req.json()) as { skuId: string; qty: number };
    const row = await services.fulfillment.setInventory(body.skuId, body.qty);
    return c.json({ inventory: row }, 201);
  });
  app.get('/api/v1/inventory', async (c) => c.json({ inventory: await services.fulfillment.listInventory() }));

  // ---- Fulfillment / payment placeholders (visible 501 gaps) -----------
  app.post('/api/v1/fulfillment/ship', async () => services.fulfillment.placeholderShip());
  app.post('/api/v1/payments', async () => services.fulfillment.placeholderPay());

  // ---- Refunds / after-sale --------------------------------------------
  app.post('/api/v1/refunds', async (c) => {
    const body = (await c.req.json()) as {
      orderId: string;
      lines: { orderItemId?: string; qty?: number; amount?: number }[];
      reason: string;
      idempotencyKey?: string;
    };
    const refund = await services.aftersales.requestRefund(body.orderId, { lines: body.lines ?? [], reason: body.reason, ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}) });
    const status = (refund.status === 'awaiting_approval' ? 423 : 201) as 423 | 201;
    return c.json({ refund }, status);
  });
  app.post('/api/v1/refunds/:id/decision', async (c) => {
    const body = (await c.req.json()) as { verdict: 'approve' | 'reject'; approver: string; comment?: string };
    if (!body.approver) throw new CommerceError('VALIDATION_FAILED', 'approver is required');
    if (body.verdict !== 'approve' && body.verdict !== 'reject') {
      throw new CommerceError('VALIDATION_FAILED', "verdict must be 'approve' or 'reject'");
    }
    const refund = await services.aftersales.decideRefund(c.req.param('id'), body.verdict, body.approver, body.comment);
    return c.json({ refund });
  });
  app.get('/api/v1/refunds', async (c) => c.json({ refunds: await services.aftersales.listRefunds() }));
  app.get('/api/v1/refunds/:id', async (c) => c.json({ refund: await services.aftersales.getRefund(c.req.param('id')) }));

  // ---- Listings (content + publish) ------------------------------------
  app.post('/api/v1/listings', async (c) => {
    const body = await c.req.json();
    // T-M9-01/J1: image/URL listing extraction is opt-in per request. Empty or
    // non-string entries are dropped so a malformed body never reaches the
    // ingest port; when nothing usable remains the request stays text-only.
    const imageUrls: string[] = Array.isArray(body.imageUrls)
      ? body.imageUrls.filter((u: unknown): u is string => typeof u === 'string' && u.trim() !== '')
      : [];
    const pageUrl =
      typeof body.url === 'string' && body.url.trim() !== '' ? body.url : undefined;
    const ingestSource =
      imageUrls.length > 0 || pageUrl !== undefined
        ? {
            ...(imageUrls.length > 0 ? { imageUrls } : {}),
            ...(pageUrl !== undefined ? { url: pageUrl } : {}),
          }
        : undefined;
    const submission = await services.publishing.submitListing({
      productId: body.productId,
      channelAccountId: body.channelAccountId,
      contentType: body.contentType,
      sellingPoints: body.sellingPoints,
      constraints: body.constraints,
      ...(ingestSource !== undefined ? { ingestSource } : {}),
    });
    const status = (submission.status === 'awaiting_approval' ? 423 : 201) as 423 | 201;
    return c.json({ submission }, status);
  });
  app.post('/api/v1/listings/:decisionId/approve', async (c) => {
    const body = (await c.req.json()) as { approver: string; comment?: string };
    if (!body.approver) throw new CommerceError('VALIDATION_FAILED', 'approver is required');
    const submission = await services.publishing.approveListing(c.req.param('decisionId'), body.approver, body.comment);
    return c.json({ submission });
  });
  app.post('/api/v1/listings/:decisionId/reject', async (c) => {
    const body = (await c.req.json()) as { approver: string; comment?: string };
    if (!body.approver) throw new CommerceError('VALIDATION_FAILED', 'approver is required');
    const result = await services.publishing.rejectListing(c.req.param('decisionId'), body.approver, body.comment);
    return c.json({ result });
  });

  // ---- Content operations (G7) ------------------------------------------
  // Registered before `/api/v1/content/:id`: Hono matches in declaration
  // order, so these literal segments must win over the id pattern or
  // `GET /content/roi` would be read as a content id.
  app.post('/api/v1/content/plan', async (c) => {
    const body = await c.req.json();
    const slot = await services.contentPlans.schedule({
      productId: String(body.productId ?? '').trim(),
      channel: String(body.channel ?? '').trim(),
      contentType: body.contentType,
      scheduledAt: String(body.scheduledAt ?? '').trim(),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.note === 'string' ? { note: body.note } : {}),
    });
    return c.json({ plan: slot }, 201);
  });
  app.get('/api/v1/content/plan', async (c) => {
    const channel = c.req.query('channel');
    const status = c.req.query('status');
    const slots = await services.contentPlans.list({
      ...(channel ? { channel } : {}),
      ...(status ? { status: status as 'scheduled' | 'consumed' | 'cancelled' } : {}),
    });
    return c.json({ plan: slots });
  });
  app.get('/api/v1/content/plan/due', async (c) => {
    return c.json({ plan: await services.contentPlans.due() });
  });
  app.post('/api/v1/content/plan/:id/consume', async (c) => {
    const body = await c.req.json();
    const slot = await services.contentPlans.consume(c.req.param('id'), String(body.contentId ?? '').trim());
    return c.json({ plan: slot });
  });
  app.post('/api/v1/content/plan/:id/cancel', async (c) => {
    const body = await c.req.json().catch(() => ({}) as { reason?: string });
    const slot = await services.contentPlans.cancel(c.req.param('id'), typeof body.reason === 'string' ? body.reason : undefined);
    return c.json({ plan: slot });
  });

  app.post('/api/v1/content/metrics', async (c) => {
    const body = await c.req.json();
    const metric = await services.contentPerformance.record({
      contentId: String(body.contentId ?? '').trim(),
      productId: String(body.productId ?? '').trim(),
      channel: String(body.channel ?? '').trim(),
      ...(typeof body.recordedAt === 'string' ? { recordedAt: body.recordedAt } : {}),
      ...(typeof body.impressions === 'number' ? { impressions: body.impressions } : {}),
      ...(typeof body.clicks === 'number' ? { clicks: body.clicks } : {}),
      ...(typeof body.conversions === 'number' ? { conversions: body.conversions } : {}),
      ...(typeof body.gmv === 'number' ? { gmv: body.gmv } : {}),
      ...(typeof body.adSpend === 'number' ? { adSpend: body.adSpend } : {}),
      ...(typeof body.currency === 'string' ? { currency: body.currency } : {}),
    });
    return c.json({ metric }, 201);
  });
  app.get('/api/v1/content/metrics', async (c) => {
    const channel = c.req.query('channel');
    const contentId = c.req.query('contentId');
    const filter = {
      ...(channel ? { channel } : {}),
      ...(contentId ? { contentId } : {}),
    };
    return c.json({
      metrics: await services.contentPerformance.list(filter),
      summary: await services.contentPerformance.summarizeByChannel(),
    });
  });

  // RPA read-back: collect platform metrics through a registered adapter and
  // write them back as content measurements. Registered before
  // `/api/v1/content/:id`-shaped routes (none today) and after the plain
  // `/content/metrics` handler, which shares the prefix but not the segment
  // count. The ops bearer guard above covers this path: resource `content`,
  // write scope.
  app.post('/api/v1/content/metrics/rpa', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      platform?: unknown;
      since?: unknown;
      stateDir?: unknown;
      byExternalId?: unknown;
      defaults?: unknown;
    };
    const platform = typeof body.platform === 'string' ? body.platform.trim() : '';
    if (!platform) throw new CommerceError('VALIDATION_FAILED', 'platform is required');
    const adapter = getMetricsAdapter(platform);
    if (!adapter) {
      throw new CommerceError('RPA_PLATFORM_UNKNOWN', `unknown_platform: ${platform}`, false, {
        registered: listMetricsAdapters(),
      });
    }
    const since =
      typeof body.since === 'number' && Number.isFinite(body.since) && body.since >= 0 ? body.since : 0;
    const stateDir =
      typeof body.stateDir === 'string' && body.stateDir.trim() !== ''
        ? body.stateDir.trim()
        : (process.env['COMMERCE_RPA_STATE_DIR'] ?? join(tmpdir(), 'commerce-rpa-state'));
    const byExternalId =
      body.byExternalId !== null && typeof body.byExternalId === 'object' && !Array.isArray(body.byExternalId)
        ? (body.byExternalId as Record<string, RpaRowTarget>)
        : undefined;
    const defaults =
      body.defaults !== null && typeof body.defaults === 'object' && !Array.isArray(body.defaults)
        ? (body.defaults as { productId?: string; channel?: string })
        : undefined;

    try {
      const result = await collectAndRecordMetrics({
        adapter,
        stateDir,
        since,
        ...(byExternalId ? { byExternalId } : {}),
        ...(defaults ? { defaults } : {}),
        record: (input) => services.contentPerformance.record(input),
      });
      return c.json(result);
    } catch (error) {
      // Throttling and validation keep their own codes; everything the adapter
      // throws is a 502 with the adapter's message, which is the actionable part.
      if (error instanceof CommerceError) throw error;
      throw new CommerceError(
        'RPA_COLLECT_FAILED',
        error instanceof Error ? error.message : String(error),
        true,
        { platform },
      );
    }
  });

  app.post('/api/v1/content/costs', async (c) => {
    const body = await c.req.json();
    const cost = await services.contentCosts.record({
      contentId: String(body.contentId ?? '').trim(),
      productId: String(body.productId ?? '').trim(),
      channel: String(body.channel ?? '').trim(),
      costAmount: body.costAmount,
      ...(typeof body.currency === 'string' ? { currency: body.currency } : {}),
      ...(typeof body.capturedAt === 'string' ? { capturedAt: body.capturedAt } : {}),
      ...(typeof body.note === 'string' ? { note: body.note } : {}),
    });
    return c.json({ cost }, 201);
  });
  app.get('/api/v1/content/costs', async (c) => {
    const channel = c.req.query('channel');
    const contentId = c.req.query('contentId');
    const filter = {
      ...(channel ? { channel } : {}),
      ...(contentId ? { contentId } : {}),
    };
    return c.json({ costs: await services.contentCosts.list(filter), totals: await services.contentCosts.byContent() });
  });

  app.get('/api/v1/content/brand-assets', async (c) => {
    const channel = c.req.query('channel');
    const type = c.req.query('type');
    return c.json({
      assets: await services.brandAssets.list({
        ...(channel ? { channel } : {}),
        ...(type ? { type: type as 'logo' | 'palette' | 'tone' | 'banned_word' | 'reference' } : {}),
      }),
    });
  });
  app.post('/api/v1/content/brand-assets', async (c) => {
    const body = await c.req.json();
    const asset = await services.brandAssets.add({
      type: body.type,
      label: String(body.label ?? '').trim(),
      ...(typeof body.channel === 'string' ? { channel: body.channel } : {}),
      ...(typeof body.uri === 'string' ? { uri: body.uri } : {}),
      ...(Array.isArray(body.tags) ? { tags: body.tags.filter((t: unknown): t is string => typeof t === 'string') } : {}),
    });
    return c.json({ asset }, 201);
  });
  app.delete('/api/v1/content/brand-assets/:id', async (c) => {
    await services.brandAssets.remove(c.req.param('id'));
    return c.json({ removed: c.req.param('id') });
  });

  app.post('/api/v1/content/compliance', async (c) => {
    const body = await c.req.json();
    // An explicit platform wins; a channel is mapped to its platform; neither
    // means `custom`, which is permissive on purpose.
    const platform: PlatformId =
      typeof body.platform === 'string'
        ? (body.platform as PlatformId)
        : platformForChannel(typeof body.channel === 'string' ? body.channel : '');
    const result = checkCopy({
      platform,
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      body: typeof body.body === 'string' ? body.body : '',
      ...(Array.isArray(body.extraBanned)
        ? { extraBanned: body.extraBanned.filter((w: unknown): w is string => typeof w === 'string') }
        : {}),
    });
    return c.json({ compliance: result });
  });

  app.get('/api/v1/content/roi', async (c) => {
    const roi = new ContentRoiReadModel(services.contentPerformance, services.contentCosts);
    return c.json({ rows: await roi.rows(), summary: await roi.summarizeByChannel() });
  });

  // ---- Published content (read-only projection) --------------------------
  app.get('/api/v1/content', async (c) => c.json({ content: await services.contentReadModel.listContent() }));
  app.get('/api/v1/content/:id', async (c) => c.json({ content: await services.contentReadModel.getContent(c.req.param('id')) }));

  // ---- Local audit event stream ----------------------------------------
  app.get('/api/v1/events', async (c) => {
    const refType = c.req.query('refType');
    const refId = c.req.query('refId');
    const eventType = c.req.query('eventType');
    const events = await services.events.list({
      ...(refType ? { refType } : {}),
      ...(refId ? { refId } : {}),
      ...(eventType ? { eventType } : {}),
    });
    return c.json({ events });
  });

  app.get('/api/v1/dashboard', async (c) =>
    c.json({ metrics: await services.dashboard.getMetrics() }),
  );
}
