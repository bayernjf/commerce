import type { RouterRoute } from 'hono/types';

interface Operation {
  tags: string[];
  summary: string;
  operationId: string;
  security?: Record<string, string[]>[];
  parameters?: unknown[];
  requestBody?: unknown;
  responses: Record<string, unknown>;
}

const TAGS: Record<string, string> = {
  research: 'Read-only signal collection, insights and reports',
  crm: 'Contacts, leads, follow-ups and imports',
  match: 'Buyer demand and supplier offer matching',
  outreach: 'Campaigns and zeus-gated draft lifecycle',
  sales: 'Quotes, contracts, orders and invoices',
  system: 'Health, metrics and API contract',
  mcp: 'Model Context Protocol endpoint',
  callbacks: 'Signed ESP receipt and unsubscribe callbacks',
};


const str = { type: 'string' } as const;
const num = { type: 'number' } as const;
const dt = { type: 'string', format: 'date-time' } as const;
const nullableStr = { type: ['string', 'null'] } as const;

function obj(required: string[], properties: Record<string, unknown>): Record<string, unknown> {
  return { type: 'object', required, properties };
}

const ITEM_SCHEMAS: Record<string, Record<string, unknown>> = {
  Contact: obj(['id', 'name', 'sourceType', 'sourceRefs', 'createdAt', 'updatedAt'], {
    id: str,
    name: str,
    company: str,
    title: str,
    email: str,
    sourceType: str,
    sourceRefs: { type: 'array', items: str },
    createdAt: dt,
    updatedAt: dt,
  }),
  Lead: obj(['id', 'sourceType', 'title', 'summary', 'score', 'scoreBreakdown', 'status', 'createdAt', 'updatedAt'], {
    id: str,
    sourceType: str,
    sourceSignalId: str,
    sourceRef: str,
    title: str,
    summary: str,
    score: num,
    scoreBreakdown: { type: 'object', additionalProperties: true },
    status: { type: 'string', enum: ['new', 'qualified', 'contacted', 'replied', 'meeting', 'won', 'lost', 'disqualified'] },
    contactId: nullableStr,
    createdAt: dt,
    updatedAt: dt,
  }),
  LeadEvent: obj(['id', 'leadId', 'fromStatus', 'toStatus', 'note', 'createdAt'], {
    id: str,
    leadId: str,
    fromStatus: str,
    toStatus: str,
    note: str,
    createdAt: dt,
  }),
  LeadFollowup: obj(['id', 'leadId', 'action', 'note', 'sourceSignalIds', 'createdAt'], {
    id: str,
    leadId: str,
    action: str,
    note: str,
    dueAt: dt,
    doneAt: dt,
    sourceSignalIds: { type: 'array', items: str },
    createdAt: dt,
  }),
  QuoteLineItem: obj(['description', 'qty', 'unitAmountCents', 'currency'], {
    description: str,
    qty: num,
    unitAmountCents: num,
    currency: str,
  }),
  Quote: obj(['id', 'customerName', 'lineItems', 'amountCents', 'currency', 'status', 'note', 'createdAt', 'updatedAt'], {
    id: str,
    leadId: nullableStr,
    customerName: str,
    customerEmail: str,
    lineItems: { type: 'array', items: { $ref: '#/components/schemas/QuoteLineItem' } },
    amountCents: num,
    currency: str,
    status: { type: 'string', enum: ['draft', 'pending_approval', 'approved', 'sent', 'accepted', 'rejected'] },
    note: str,
    decisionId: nullableStr,
    sentAt: dt,
    acceptedAt: dt,
    rejectedAt: dt,
    createdAt: dt,
    updatedAt: dt,
  }),
  QuoteEvent: obj(['id', 'quoteId', 'fromStatus', 'toStatus', 'note', 'createdAt'], {
    id: str,
    quoteId: str,
    fromStatus: str,
    toStatus: str,
    note: str,
    decisionId: nullableStr,
    createdAt: dt,
  }),
  Contract: obj(['id', 'quoteId', 'termsSnapshot', 'status', 'note', 'createdAt', 'updatedAt'], {
    id: str,
    quoteId: str,
    termsSnapshot: { type: 'object', additionalProperties: true },
    status: { type: 'string', enum: ['draft', 'pending_approval', 'approved', 'sent', 'signed', 'cancelled'] },
    note: str,
    decisionId: nullableStr,
    sentAt: dt,
    signedAt: dt,
    createdAt: dt,
    updatedAt: dt,
  }),
  Order: obj(['id', 'orderNo', 'quoteId', 'amountCents', 'currency', 'deliveryStatus', 'note', 'createdAt', 'updatedAt'], {
    id: str,
    orderNo: str,
    quoteId: str,
    contractId: nullableStr,
    amountCents: num,
    currency: str,
    deliveryStatus: { type: 'string', enum: ['pending', 'delivered', 'verified'] },
    invoiceRef: nullableStr,
    note: str,
    deliveredAt: dt,
    verifiedAt: dt,
    createdAt: dt,
    updatedAt: dt,
  }),
  OrderEvent: obj(['id', 'orderId', 'fromStatus', 'toStatus', 'kind', 'note', 'createdAt'], {
    id: str,
    orderId: str,
    fromStatus: str,
    toStatus: str,
    kind: str,
    note: str,
    createdAt: dt,
  }),
  Invoice: obj(['id', 'orderId', 'amountCents', 'currency', 'status', 'issuedAt', 'createdAt', 'updatedAt'], {
    id: str,
    orderId: str,
    amountCents: num,
    currency: str,
    status: str,
    externalRef: nullableStr,
    issuedAt: dt,
    createdAt: dt,
    updatedAt: dt,
  }),
  Campaign: obj(['id', 'name', 'status', 'createdAt', 'updatedAt'], {
    id: str,
    name: str,
    topicId: nullableStr,
    status: { type: 'string', enum: ['draft', 'active', 'paused', 'done'] },
    createdAt: dt,
    updatedAt: dt,
  }),
  OutreachDraft: obj(['id', 'campaignId', 'leadId', 'toEmail', 'subject', 'bodyText', 'locale', 'status', 'createdAt', 'updatedAt'], {
    id: str,
    campaignId: str,
    leadId: str,
    toEmail: str,
    subject: str,
    bodyText: str,
    bodyHtml: nullableStr,
    locale: str,
    status: { type: 'string', enum: ['draft', 'pending_approval', 'approved', 'queued', 'sent', 'bounced', 'replied', 'cancelled'] },
    decisionId: nullableStr,
    messageId: nullableStr,
    createdAt: dt,
    updatedAt: dt,
  }),
  OutreachEvent: obj(['id', 'draftId', 'type', 'note', 'createdAt'], {
    id: str,
    draftId: str,
    type: str,
    note: str,
    decisionId: nullableStr,
    messageId: nullableStr,
    createdAt: dt,
  }),
  SuppressedEmail: obj(['email', 'reason', 'createdAt'], {
    email: str,
    reason: str,
    createdAt: dt,
  }),
  BuyerDemand: obj(['id', 'title', 'category', 'currency', 'description', 'status', 'createdAt', 'updatedAt'], {
    id: str,
    title: str,
    category: str,
    quantity: num,
    priceMin: num,
    priceMax: num,
    currency: str,
    deadline: str,
    region: str,
    email: str,
    description: str,
    sourceSignalId: nullableStr,
    status: { type: 'string', enum: ['open', 'closed'] },
    createdAt: dt,
    updatedAt: dt,
  }),
  SupplierOffer: obj(['id', 'title', 'category', 'currency', 'description', 'status', 'createdAt', 'updatedAt'], {
    id: str,
    title: str,
    category: str,
    capacity: str,
    price: num,
    moq: num,
    currency: str,
    region: str,
    email: str,
    credentials: str,
    description: str,
    sourceSignalId: nullableStr,
    status: { type: 'string', enum: ['open', 'closed'] },
    createdAt: dt,
    updatedAt: dt,
  }),
  Match: obj(['id', 'buyerDemandId', 'supplierOfferId', 'score', 'reasons', 'status', 'createdAt', 'updatedAt'], {
    id: str,
    buyerDemandId: str,
    supplierOfferId: str,
    score: num,
    reasons: { type: 'array', items: str },
    status: { type: 'string', enum: ['suggested', 'accepted', 'rejected'] },
    createdAt: dt,
    updatedAt: dt,
  }),
};

function pageSchemas(items: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.keys(items).map((name) => [
      `${name}Page`,
      obj(['items', 'nextCursor'], {
        items: { type: 'array', items: { $ref: `#/components/schemas/${name}` } },
        nextCursor: { type: ['string', 'null'] },
      }),
    ]),
  );
}

const REQUEST_SCHEMAS: Record<string, Record<string, unknown>> = {
  ContactInput: obj([], { name: str, company: str, title: str, email: str, sourceType: str, sourceRefs: { type: 'array', items: str } }),
  LeadInput: obj([], { title: str, summary: str, sourceType: str, sourceRef: str, sourceSignalId: str }),
  FollowupInput: obj([], { action: str, note: str, dueAt: dt, sourceSignalIds: { type: 'array', items: str } }),
  QuoteInput: obj([], {
    leadId: str,
    customerName: str,
    customerEmail: str,
    lineItems: { type: 'array', items: { $ref: '#/components/schemas/QuoteLineItem' } },
    note: str,
  }),
  CampaignInput: obj([], { name: str, topicId: str }),
  BuyerDemandInput: obj([], {
    title: str,
    category: str,
    quantity: num,
    priceMin: num,
    priceMax: num,
    currency: str,
    deadline: str,
    region: str,
    email: str,
    description: str,
    sourceSignalId: str,
  }),
  SupplierOfferInput: obj([], {
    title: str,
    category: str,
    capacity: str,
    price: num,
    moq: num,
    currency: str,
    region: str,
    email: str,
    credentials: str,
    description: str,
    sourceSignalId: str,
  }),
  TopicInput: obj([], {
    title: str,
    description: str,
    keywords: { type: 'array', items: str },
    signalTypes: { type: 'array', items: str },
    language: str,
  }),
};

const KEY_REQUEST_BODIES: Record<string, string> = {
  '/api/v1/research/topics': 'TopicInput',
  '/api/v1/crm/contacts': 'ContactInput',
  '/api/v1/crm/leads': 'LeadInput',
  '/api/v1/crm/leads/{id}/followups': 'FollowupInput',
  '/api/v1/sales/quotes': 'QuoteInput',
  '/api/v1/outreach/campaigns': 'CampaignInput',
  '/api/v1/match/demands': 'BuyerDemandInput',
  '/api/v1/match/offers': 'SupplierOfferInput',
};

const KEY_RESPONSES: Record<string, string> = {
  '/api/v1/research/topics': 'TopicPage',
  '/api/v1/research/signals': 'SignalPage',
  '/api/v1/research/insights': 'InsightPage',
  '/api/v1/research/topics/{id}/reports': 'ReportPage',
  '/api/v1/research/topics/{id}': 'ResearchTopic',
  '/api/v1/research/reports/{id}': 'ResearchReport',
  '/api/v1/crm/contacts': 'ContactPage',
  '/api/v1/crm/contacts/{id}': 'Contact',
  '/api/v1/crm/leads': 'LeadPage',
  '/api/v1/crm/leads/{id}': 'Lead',
  '/api/v1/crm/leads/{id}/events': 'LeadEventPage',
  '/api/v1/crm/leads/{id}/followups': 'LeadFollowupPage',
  '/api/v1/crm/watch/due': 'LeadFollowupPage',
  '/api/v1/sales/quotes': 'QuotePage',
  '/api/v1/sales/quotes/{id}': 'Quote',
  '/api/v1/sales/quotes/{id}/events': 'QuoteEventPage',
  '/api/v1/sales/orders': 'OrderPage',
  '/api/v1/sales/orders/{id}': 'Order',
  '/api/v1/sales/orders/{id}/events': 'OrderEventPage',
  '/api/v1/sales/orders/{id}/invoice': 'Invoice',
  '/api/v1/sales/contracts/{id}': 'Contract',
  '/api/v1/outreach/campaigns': 'CampaignPage',
  '/api/v1/outreach/campaigns/{id}': 'Campaign',
  '/api/v1/outreach/campaigns/{id}/drafts': 'OutreachDraftPage',
  '/api/v1/outreach/drafts/{id}/events': 'OutreachEventPage',
  '/api/v1/outreach/suppressed': 'SuppressedEmailPage',
  '/api/v1/match/demands': 'BuyerDemandPage',
  '/api/v1/match/offers': 'SupplierOfferPage',
  '/api/v1/match/matches': 'MatchPage',
};

function tagFor(path: string): string {
  if (path.startsWith('/api/v1/research')) return 'research';
  if (path.startsWith('/api/v1/crm')) return 'crm';
  if (path.startsWith('/api/v1/match')) return 'match';
  if (path.startsWith('/api/v1/outreach')) return 'outreach';
  if (path.startsWith('/api/v1/sales')) return 'sales';
  if (path === '/mcp') return 'mcp';
  if (path.startsWith('/pub/')) return 'callbacks';
  return 'system';
}

function operationId(method: string, path: string): string {
  return `${method}_${path.replace(/[{}]/g, '').replace(/[^a-zA-Z0-9]+/g, '_')}`.replace(
    /_+/g,
    '_',
  ).replace(/_$/, '');
}

function summary(method: string, path: string): string {
  const name = path.split('/').filter(Boolean).slice(-1)[0] ?? 'root';
  const verb = method === 'GET' ? 'Read' : method === 'POST' ? 'Create or act on' : method;
  return `${verb} ${name}`;
}

function securityFor(path: string): Record<string, string[]>[] | undefined {
  if (path === '/mcp') return [{ mcpBearer: [] }];
  if (path.startsWith('/api/v1/')) return [{ bearerAuth: [] }];
  return undefined;
}

function pathParameters(path: string): unknown[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

function pageParameters(path: string, method: string): unknown[] {
  const schemaName = KEY_RESPONSES[path];
  if (method.toLowerCase() !== 'get' || schemaName === undefined || !schemaName.endsWith('Page')) return [];
  return [
    {
      name: 'limit',
      in: 'query',
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
    },
    {
      name: 'cursor',
      in: 'query',
      required: false,
      schema: { type: 'string' },
      description: 'Opaque nextCursor returned by the previous page.',
    },
  ];
}

function successSchema(path: string, method: string): Record<string, unknown> {
  const key = KEY_RESPONSES[path];
  if (key && method.toLowerCase() === 'get') return { $ref: `#/components/schemas/${key}` };
  if (method.toLowerCase() === 'get' && path.startsWith('/api/v1/')) {
    return { $ref: '#/components/schemas/Page' };
  }
  return { type: 'object', additionalProperties: true };
}

/** Build an OpenAPI 3.1 document from the routes Hono actually registered. */
export function buildOpenApi(
  routes: readonly RouterRoute[],
  options: { version: string; serverUrl?: string } = { version: '0.1.0' },
): Record<string, unknown> {
  const paths: Record<string, Record<string, Operation>> = {};
  for (const route of routes) {
    if (route.method === 'ALL') continue;
    const fullPath = (`${route.basePath === '/' ? '' : route.basePath}${route.path}` || '/').replace(
      /:([A-Za-z0-9_]+)/g,
      '{$1}',
    );
    if (!fullPath.startsWith('/')) continue;
    if (fullPath === '/docs' || fullPath === '/openapi.json') continue;
    if (!fullPath.startsWith('/api/v1/') && fullPath !== '/mcp' && !fullPath.startsWith('/pub/')) {
      // Keep health and metrics in the contract as system operations.
      if (fullPath !== '/healthz' && fullPath !== '/livez' && fullPath !== '/readyz' && fullPath !== '/metrics') {
        continue;
      }
    }
    const method = route.method.toLowerCase();
    if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
    const parameters = [...pathParameters(fullPath), ...pageParameters(fullPath, method)];
    const op: Operation = {
      tags: [tagFor(fullPath)],
      summary: summary(method, fullPath),
      operationId: operationId(method, fullPath),
      responses: {
        '2XX': {
          description: 'Success',
          content: { 'application/json': { schema: successSchema(fullPath, method) } },
        },
        400: { $ref: '#/components/responses/BadRequest' },
        401: { $ref: '#/components/responses/Unauthorized' },
        404: { $ref: '#/components/responses/NotFound' },
        409: { $ref: '#/components/responses/Conflict' },
        422: { $ref: '#/components/responses/Unprocessable' },
        '5XX': { $ref: '#/components/responses/Internal' },
      },
    };
    if (parameters.length > 0) op.parameters = parameters;
    const security = securityFor(fullPath);
    if (security) op.security = security;
    if (method === 'post' || method === 'put' || method === 'patch') {
      const requestSchema = KEY_REQUEST_BODIES[fullPath];
      op.requestBody = {
        required: false,
        content: {
          'application/json': {
            schema: requestSchema
              ? { $ref: `#/components/schemas/${requestSchema}` }
              : { type: 'object', additionalProperties: true },
          },
        },
      };
    }
    paths[fullPath] ??= {};
    paths[fullPath]![method] = op;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'growth-os API',
      version: options.version,
      description:
        'Read-only research plus CRM, matching, outreach and sales operations. Every /api/v1 route uses Bearer auth; callbacks use HMAC signatures; /mcp uses its own token.',
    },
    servers: [{ url: options.serverUrl ?? '/' }],
    tags: Object.entries(TAGS).map(([name, description]) => ({ name, description })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
        mcpBearer: { type: 'http', scheme: 'bearer' },
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['code', 'message', 'retryable'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            retryable: { type: 'boolean' },
          },
        },
        Page: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { type: 'object', additionalProperties: true } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        TopicPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/ResearchTopic' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        SignalPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/Signal' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        InsightPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/Insight' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        ReportPage: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/ResearchReport' } },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        ResearchTopic: {
          type: 'object',
          required: ['id', 'title', 'keywords', 'signalTypes', 'language', 'status'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            keywords: { type: 'array', items: { type: 'string' } },
            signalTypes: { type: 'array', items: { type: 'string' } },
            language: { type: 'string' },
            status: { type: 'string', enum: ['draft', 'running', 'done', 'failed'] },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        Signal: {
          type: 'object',
          required: ['id', 'topicId', 'title', 'url', 'score'],
          properties: {
            id: { type: 'string' },
            topicId: { type: 'string' },
            provider: { type: 'string' },
            signalType: { type: 'string' },
            title: { type: 'string' },
            content: { type: 'string' },
            url: { type: 'string' },
            score: { type: 'number' },
            scoreBreakdown: { type: 'object', additionalProperties: true },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        Insight: {
          type: 'object',
          required: ['id', 'topicId', 'category', 'title', 'status'],
          properties: {
            id: { type: 'string' },
            topicId: { type: 'string' },
            category: { type: 'string' },
            title: { type: 'string' },
            summary: { type: 'string' },
            signalIds: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['pending_review', 'confirmed', 'rejected'] },
            createdAt: { type: 'string', format: 'date-time' },
            reviewedAt: { type: 'string', format: 'date-time' },
          },
        },
        ResearchReport: {
          type: 'object',
          required: ['id', 'topicId', 'version', 'mode', 'markdown'],
          properties: {
            id: { type: 'string' },
            topicId: { type: 'string' },
            version: { type: 'number' },
            mode: { type: 'string' },
            stats: { type: 'object', additionalProperties: true },
            topSignals: { type: 'array', items: { $ref: '#/components/schemas/Signal' } },
            insights: { type: 'array', items: { $ref: '#/components/schemas/Insight' } },
            markdown: { type: 'string' },
            generatedAt: { type: 'string', format: 'date-time' },
          },
        },
        ...ITEM_SCHEMAS,
        ...pageSchemas(ITEM_SCHEMAS),
        ...REQUEST_SCHEMAS,
      },
      responses: {
        BadRequest: { description: 'Validation failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Unauthorized: { description: 'Missing or invalid bearer token', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        NotFound: { description: 'Resource not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Conflict: { description: 'State transition conflict', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Unprocessable: { description: 'Dependency or credential missing', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        Internal: { description: 'Internal error (details are logged server-side)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    },
  };
}

export function swaggerHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>growth-os API</title>
<style>
:root{color-scheme:light dark;--bg:#f7f7f8;--panel:#fff;--ink:#18181b;--muted:#6b7280;--line:#e5e7eb;--accent:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#111113;--panel:#1c1c1f;--ink:#f4f4f5;--muted:#a1a1aa;--line:#303036;--accent:#60a5fa}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
header{position:sticky;top:0;z-index:2;display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:14px 20px;background:var(--panel);border-bottom:1px solid var(--line)}
h1{font-size:16px;margin:0 12px 0 0}input,textarea,button{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:6px 9px}
input:focus,textarea:focus,button:focus{outline:2px solid var(--accent);outline-offset:1px}button{cursor:pointer;background:var(--panel)}
main{max-width:1180px;margin:0 auto;padding:20px}.tag{margin:26px 0 10px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.op{background:var(--panel);border:1px solid var(--line);border-radius:8px;margin:8px 0;overflow:hidden}.op>summary{display:flex;gap:10px;align-items:center;padding:10px 12px;cursor:pointer;list-style:none}.op>summary::-webkit-details-marker{display:none}
.method{min-width:58px;text-align:center;font-weight:700;font-size:11px;padding:3px 6px;border-radius:4px;color:#fff;background:#6b7280}.method.get{background:#2563eb}.method.post{background:#059669}.method.put,.method.patch{background:#d97706}.method.delete{background:#dc2626}
.path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;overflow-wrap:anywhere}.sum{color:var(--muted);margin-left:auto;text-align:right}.body{padding:4px 14px 14px;border-top:1px solid var(--line)}
table{width:100%;border-collapse:collapse;margin:8px 0}th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}th{font-size:12px;color:var(--muted);font-weight:600}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);padding:10px;border-radius:6px;border:1px solid var(--line);max-height:320px;overflow:auto}
.try{display:grid;gap:8px;margin-top:10px;padding-top:10px;border-top:1px dashed var(--line)}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.row label{min-width:110px;color:var(--muted);font-size:12px}.row input,.row textarea{flex:1;min-width:180px}
.muted{color:var(--muted)}.err{color:#dc2626}.ok{color:#059669}.pill{font-size:11px;padding:2px 6px;border:1px solid var(--line);border-radius:999px;color:var(--muted)}
</style>
</head>
<body>
<header>
<h1>growth-os API</h1>
<input id="q" placeholder="Filter paths or operations" aria-label="Filter paths">
<input id="token" placeholder="Bearer token (stored locally)" aria-label="Bearer token" size="34">
<span class="pill">offline UI · no CDN</span>
</header>
<main id="app"><p class="muted">Loading /openapi.json…</p></main>
<script>
(function () {
  var app = document.getElementById('app');
  var q = document.getElementById('q');
  var token = document.getElementById('token');
  var spec = null;
  token.value = localStorage.getItem('growth-os-token') || '';
  token.addEventListener('input', function () { localStorage.setItem('growth-os-token', token.value); });
  q.addEventListener('input', render);

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function schemaName(schema) {
    if (!schema) return '';
    if (schema.$ref) return schema.$ref.split('/').pop();
    if (schema.type === 'array' && schema.items) return 'array&lt;' + schemaName(schema.items) + '&gt;';
    if (schema.type) return Array.isArray(schema.type) ? schema.type.join(' | ') : schema.type;
    return 'object';
  }
  function paramRows(params) {
    if (!params || !params.length) return '';
    return '<table><thead><tr><th>Name</th><th>In</th><th>Required</th><th>Type</th></tr></thead><tbody>' +
      params.map(function (p) {
        return '<tr><td><code>' + esc(p.name) + '</code></td><td>' + esc(p.in) + '</td><td>' + (p.required ? 'yes' : 'no') +
          '</td><td><code>' + schemaName(p.schema) + '</code></td></tr>';
      }).join('') + '</tbody></table>';
  }
  function bodyBlock(op) {
    var content = op.requestBody && op.requestBody.content && op.requestBody.content['application/json'];
    if (!content) return '';
    return '<p><strong>Request body</strong> <code>' + schemaName(content.schema) + '</code></p>';
  }
  function responseBlock(op) {
    var entries = Object.keys(op.responses || {});
    if (!entries.length) return '';
    return '<p><strong>Responses</strong></p><table><thead><tr><th>Status</th><th>Schema</th><th>Description</th></tr></thead><tbody>' +
      entries.map(function (code) {
        var r = op.responses[code] || {};
        var schema = r.content && r.content['application/json'] && r.content['application/json'].schema;
        return '<tr><td><code>' + esc(code) + '</code></td><td><code>' + (schema ? schemaName(schema) : '—') + '</code></td><td>' + esc(r.description || '') + '</td></tr>';
      }).join('') + '</tbody></table>';
  }
  function tryBlock(path, method, op) {
    var params = (op.parameters || []).filter(function (p) { return p.in === 'path' || p.in === 'query'; });
    var fields = params.map(function (p) {
      return '<div class="row"><label for="p-' + esc(path + method + p.name) + '">' + esc(p.name) + ' (' + esc(p.in) + ')</label><input id="p-' +
        esc(path + method + p.name) + '" data-param="' + esc(p.name) + '" data-in="' + esc(p.in) + '" placeholder="' + esc(schemaName(p.schema)) + '"></div>';
    }).join('');
    var hasBody = op.requestBody && op.requestBody.content && op.requestBody.content['application/json'];
    return '<div class="try" data-path="' + esc(path) + '" data-method="' + esc(method) + '">' + fields +
      (hasBody ? '<div class="row"><label for="body-' + esc(path + method) + '">JSON body</label><textarea id="body-' + esc(path + method) + '" rows="4" placeholder="{ }"></textarea></div>' : '') +
      '<div class="row"><button type="button" data-send="1">Send request</button><span class="result muted"></span></div></div>';
  }
  function render() {
    if (!spec) return;
    var needle = (q.value || '').toLowerCase();
    var groups = {};
    Object.keys(spec.paths || {}).forEach(function (path) {
      Object.keys(spec.paths[path]).forEach(function (method) {
        if (['get', 'post', 'put', 'patch', 'delete'].indexOf(method) < 0) return;
        var op = spec.paths[path][method];
        var haystack = (path + ' ' + method + ' ' + (op.summary || '') + ' ' + (op.tags || []).join(' ')).toLowerCase();
        if (needle && haystack.indexOf(needle) < 0) return;
        var tag = (op.tags && op.tags[0]) || 'default';
        (groups[tag] = groups[tag] || []).push({ path: path, method: method, op: op });
      });
    });
    var out = '';
    Object.keys(groups).sort().forEach(function (tag) {
      out += '<div class="tag">' + esc(tag) + '</div>';
      groups[tag].forEach(function (item) {
        var op = item.op;
        out += '<details class="op"><summary><span class="method ' + item.method + '">' + item.method.toUpperCase() + '</span><span class="path">' +
          esc(item.path) + '</span><span class="sum">' + esc(op.summary || '') + '</span></summary><div class="body">' +
          '<p class="muted"><code>' + esc(op.operationId || '') + '</code></p>' + paramRows(op.parameters) + bodyBlock(op) + responseBlock(op) +
          tryBlock(item.path, item.method, op) + '</div></details>';
      });
    });
    app.innerHTML = out || '<p class="muted">No route matches this filter.</p>';
  }
  app.addEventListener('click', function (event) {
    var button = event.target.closest('[data-send]');
    if (!button) return;
    var box = button.closest('.try');
    var method = box.getAttribute('data-method').toUpperCase();
    var path = box.getAttribute('data-path');
    var url = new URL(path, location.origin);
    box.querySelectorAll('[data-param]').forEach(function (input) {
      if (!input.value) return;
      if (input.getAttribute('data-in') === 'path') url.pathname = url.pathname.replace('{' + input.getAttribute('data-param') + '}', encodeURIComponent(input.value));
      else url.searchParams.set(input.getAttribute('data-param'), input.value);
    });
    var init = { method: method, headers: {} };
    var bearer = token.value.trim();
    if (bearer) init.headers.Authorization = /^Bearer /i.test(bearer) ? bearer : 'Bearer ' + bearer;
    var body = box.querySelector('textarea');
    if (body && body.value.trim()) {
      init.headers['Content-Type'] = 'application/json';
      init.body = body.value;
    }
    var result = box.querySelector('.result');
    result.textContent = 'Sending…';
    result.className = 'result muted';
    fetch(url.toString(), init).then(function (res) {
      return res.text().then(function (text) {
        result.textContent = res.status + ' ' + res.statusText + ' — ' + text.slice(0, 2000);
        result.className = 'result ' + (res.ok ? 'ok' : 'err');
      });
    }).catch(function (err) {
      result.textContent = String(err);
      result.className = 'result err';
    });
  });
  fetch('/openapi.json').then(function (res) { return res.json(); }).then(function (json) {
    spec = json;
    render();
  }).catch(function (err) {
    app.innerHTML = '<p class="err">Failed to load /openapi.json: ' + esc(err) + '</p>';
  });
})();
</script>
</body>
</html>`;
}
