import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setupHarness, teardownHarness, type TestHarness } from './helpers/harness.js';
import { createApp } from '../src/server.js';
import { createServices } from '../src/services.js';
import { SqliteDriver } from '../src/storage/sqlite/sqlite-driver.js';
import { migrateUp } from '../src/storage/migrate.js';
import { ZeusDecisionClient } from '../src/decision/zeus-decision-client.js';
import { ContentRoiReadModel } from '../src/content/content-roi.js';
import {
  checkCopy,
  complianceArtifact,
  platformForChannel,
  PLATFORM_SPECS,
  AD_LAW_BANNED_WORDS,
} from '../src/content/compliance.js';
import type { ContentClient, ContentRequest, ContentCandidate } from '../src/content/types.js';

/**
 * G7 content operations: brand assets, content plan, performance, cost, and
 * the ROI projection that reads the last two. Every module is asserted
 * through its real caller, not just by round-tripping its own rows:
 *
 *  - brand assets are read by listing submission (constraints on the loom request)
 *  - the plan is read by listing submission (validated before content, consumed after publish)
 *  - performance and cost are read by the ROI report
 */

/** Content client that remembers what the publishing path actually asked for. */
class RecordingContentClient implements ContentClient {
  readonly source = 'stub' as const;
  requests: ContentRequest[] = [];

  constructor(private readonly body: { title: string; text: string } = { title: 'title', text: 'text' }) {}

  async request(input: ContentRequest): Promise<ContentCandidate> {
    this.requests.push(input);
    return {
      id: `stub_${this.requests.length}`,
      productId: input.productId,
      channel: input.channel,
      contentType: input.contentType,
      body: this.body,
      status: 'pending_review',
      evidenceRefs: [],
      source: 'stub',
      createdAt: new Date().toISOString(),
    };
  }

  async review(id: string, decision: 'confirmed' | 'modified' | 'rejected'): Promise<ContentCandidate> {
    return {
      id,
      productId: 'p',
      channel: 'sandbox-douyin',
      contentType: 'detail',
      body: { title: 'title', text: 'text' },
      status: decision === 'confirmed' ? 'confirmed' : decision === 'modified' ? 'modified' : 'rejected',
      evidenceRefs: [],
      source: 'stub',
      createdAt: new Date().toISOString(),
    };
  }
}

describe('G7 brand assets', () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await setupHarness();
  });
  afterEach(async () => teardownHarness(h));

  it('stores assets as events and folds them into content constraints by channel', async () => {
    const brand = h.services.brandAssets;
    await brand.add({ type: 'banned_word', label: '全网最低' });
    await brand.add({ type: 'banned_word', label: '第一' });
    await brand.add({ type: 'tone', label: '演示' });
    await brand.add({ type: 'logo', label: 'demonstration', channel: 'sandbox-douyin' });
    await brand.add({ type: 'reference', label: 'other-shop-only', channel: 'other-channel' });

    const constraints = await brand.constraintsFor('sandbox-douyin');
    // Sorted by code point so the list is stable across runs.
    expect(constraints.banned).toEqual(['全网最低', '第一'].sort());
    // All non-banned assets contribute their label as a brand word;
    // the reference scoped to another channel does not leak in.
    expect(constraints.brand).toEqual(['演示', 'demonstration'].sort());
    expect(constraints.brand).not.toContain('other-shop-only');
  });

  it('lists per type and channel, and a removed asset disappears from both list and constraints', async () => {
    const brand = h.services.brandAssets;
    const forbidden = await brand.add({ type: 'banned_word', label: '最低价' });
    await brand.add({ type: 'palette', label: 'brand-blue' });

    expect((await brand.list({ type: 'banned_word' })).map((a) => a.label)).toEqual(['最低价']);
    expect((await brand.list({ channel: 'sandbox-douyin' })).length).toBe(2);

    await brand.remove(forbidden.id);
    expect(await brand.list({ type: 'banned_word' })).toEqual([]);
    const after = await brand.constraintsFor('sandbox-douyin');
    expect(after.banned).toEqual([]);
    expect(after.brand).toEqual(['brand-blue']);
  });

  it('rejects an unknown type, a blank label, and removing an id that never existed', async () => {
    const brand = h.services.brandAssets;
    await expect(brand.add({ type: 'unknown' as 'logo', label: 'x' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(brand.add({ type: 'logo', label: '   ' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(brand.remove('ba_nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('G7 content plan', () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await setupHarness();
  });
  afterEach(async () => teardownHarness(h));

  it('schedules a slot, reports it as due only after its time, and consumes it once', async () => {
    const plans = h.services.contentPlans;
    const past = await plans.schedule({
      productId: 'p1',
      channel: 'sandbox-douyin',
      contentType: 'detail',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    });
    const future = await plans.schedule({
      productId: 'p1',
      channel: 'sandbox-douyin',
      contentType: 'post',
      scheduledAt: '2030-01-01T00:00:00.000Z',
    });

    const due = await plans.due(new Date('2026-06-01T00:00:00.000Z'));
    expect(due.map((s) => s.id)).toEqual([past.id]);
    expect((await plans.list({ status: 'scheduled' })).length).toBe(2);

    const consumed = await plans.consume(past.id, 'dy-content-001');
    expect(consumed.status).toBe('consumed');
    expect(consumed.contentId).toBe('dy-content-001');
    // A consumed slot is no longer due: the schedule is not a to-do list of
    // things already done.
    expect((await plans.due(new Date('2026-06-01T00:00:00.000Z'))).map((s) => s.id)).not.toContain(past.id);
    expect((await plans.list({ status: 'scheduled' })).map((s) => s.id)).toEqual([future.id]);
  });

  it('refuses to consume twice, consume after cancel, or schedule with a bad timestamp', async () => {
    const plans = h.services.contentPlans;
    const slot = await plans.schedule({
      productId: 'p1',
      channel: 'sandbox-douyin',
      contentType: 'detail',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    });
    await plans.consume(slot.id, 'c1');
    await expect(plans.consume(slot.id, 'c2')).rejects.toMatchObject({ code: 'CONFLICT' });

    const other = await plans.schedule({
      productId: 'p1',
      channel: 'sandbox-douyin',
      contentType: 'post',
      scheduledAt: '2026-02-01T00:00:00.000Z',
    });
    await plans.cancel(other.id, 'product delisted');
    await expect(plans.consume(other.id, 'c3')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await plans.get(other.id))?.status).toBe('cancelled');

    await expect(
      plans.schedule({ productId: 'p1', channel: 'sandbox-douyin', contentType: 'detail', scheduledAt: 'not-a-date' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('G7 performance and cost', () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await setupHarness();
  });
  afterEach(async () => teardownHarness(h));

  it('keeps the latest snapshot per content and reports null rates instead of zero', async () => {
    const perf = h.services.contentPerformance;
    await perf.record({ contentId: 'c1', productId: 'p1', channel: 'sandbox-douyin', impressions: 0, recordedAt: '2026-01-01T00:00:00.000Z' });
    await perf.record({
      contentId: 'c1',
      productId: 'p1',
      channel: 'sandbox-douyin',
      impressions: 1000,
      clicks: 50,
      conversions: 5,
      gmv: 2000,
      adSpend: 100,
      recordedAt: '2026-01-08T00:00:00.000Z',
    });
    await perf.record({ contentId: 'c2', productId: 'p1', channel: 'sandbox-douyin', impressions: 200 });

    const latest = await perf.latestByContent();
    expect(latest.find((r) => r.contentId === 'c1')?.impressions).toBe(1000);

    const summary = await perf.summarizeByChannel();
    expect(summary).toHaveLength(1);
    const channel = summary[0]!;
    expect(channel.contentCount).toBe(2);
    expect(channel.impressions).toBe(1200);
    expect(channel.ctr).toBeCloseTo(0.0417, 4);
    // clicks 50 → cvr 5/50 = 0.1; c2 has zero clicks and must not drag it to 0
    expect(channel.cvr).toBeCloseTo(0.1, 4);

    await perf.record({ contentId: 'c3', productId: 'p1', channel: 'quiet', impressions: 500 });
    const quiet = (await perf.summarizeByChannel()).find((s) => s.channel === 'quiet');
    expect(quiet?.ctr).toBe(0);
    expect(quiet?.cvr).toBeNull();
  });

  it('rejects negative or non-finite measurements', async () => {
    await expect(
      h.services.contentPerformance.record({ contentId: 'c1', productId: 'p1', channel: 'ch', gmv: -1 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      h.services.contentPerformance.record({ contentId: 'c1', productId: 'p1', channel: 'ch', clicks: Number.NaN }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('sums cost records per content and keeps currencies apart', async () => {
    const costs = h.services.contentCosts;
    await costs.record({ contentId: 'c1', productId: 'p1', channel: 'ch', costAmount: 12.5 });
    await costs.record({ contentId: 'c1', productId: 'p1', channel: 'ch', costAmount: 7.5, note: 'editing' });
    await costs.record({ contentId: 'c1', productId: 'p1', channel: 'ch', costAmount: 3, currency: 'USD' });

    const totals = await costs.byContent();
    const cny = totals.find((t) => t.currency === 'CNY');
    const usd = totals.find((t) => t.currency === 'USD');
    expect(cny).toMatchObject({ contentId: 'c1', costAmount: 20, entries: 2 });
    expect(usd).toMatchObject({ contentId: 'c1', costAmount: 3, entries: 1 });

    await expect(
      costs.record({ contentId: 'c1', productId: 'p1', channel: 'ch', costAmount: -5 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('G7 ROI report', () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await setupHarness();
  });
  afterEach(async () => teardownHarness(h));

  it('computes net contribution and ROI, and leaves ROI null when there is no cost', async () => {
    const perf = h.services.contentPerformance;
    const costs = h.services.contentCosts;
    await perf.record({ contentId: 'c1', productId: 'p1', channel: 'ch', gmv: 1000, adSpend: 100 });
    await perf.record({ contentId: 'c2', productId: 'p1', channel: 'ch', gmv: 500, adSpend: 0 });
    await costs.record({ contentId: 'c1', productId: 'p1', channel: 'ch', costAmount: 200 });

    const roi = new ContentRoiReadModel(perf, costs);
    const rows = await roi.rows();

    const c1 = rows.find((r) => r.contentId === 'c1')!;
    expect(c1.productionCost).toBe(200);
    expect(c1.netContribution).toBe(700); // 1000 - 100 - 200
    expect(c1.roi).toBe(3.5); // 700 / 200

    const c2 = rows.find((r) => r.contentId === 'c2')!;
    expect(c2.productionCost).toBe(0);
    // No cost to divide by: an ROI of Infinity is a bug, not a result.
    expect(c2.roi).toBeNull();

    const summary = await roi.summarizeByChannel();
    expect(summary[0]).toMatchObject({ channel: 'ch', contentCount: 2, netContribution: 1200 });
    expect(summary[0]!.roi).toBe(6); // 1200 / 200
  });

  it('keeps spend whose return is unknown, and refuses a cross-currency ratio', async () => {
    const perf = h.services.contentPerformance;
    const costs = h.services.contentCosts;
    await costs.record({ contentId: 'c-only', productId: 'p1', channel: 'ch', costAmount: 50 });
    await perf.record({ contentId: 'c-usd', productId: 'p1', channel: 'ch', gmv: 100, currency: 'USD' });
    await costs.record({ contentId: 'c-usd', productId: 'p1', channel: 'ch', costAmount: 20, currency: 'CNY' });

    const rows = await new ContentRoiReadModel(perf, costs).rows();

    const only = rows.find((r) => r.contentId === 'c-only')!;
    expect(only.impressions).toBe(0);
    expect(only.productionCost).toBe(50);
    expect(only.netContribution).toBe(-50);
    expect(only.roi).toBeNull();

    const mixed = rows.find((r) => r.contentId === 'c-usd')!;
    expect(mixed.currencyMismatch).toBe(true);
    expect(mixed.roi).toBeNull();
  });
});

describe('G7 publishing integration', () => {
  let h: TestHarness;
  let driver: SqliteDriver;
  let client: RecordingContentClient;

  beforeEach(async () => {
    h = await setupHarness();
    driver = new SqliteDriver(':memory:');
    await migrateUp(driver);
    client = new RecordingContentClient();
    const decisions = new ZeusDecisionClient({ baseUrl: h.zeus.url, token: h.zeus.token });
    h.services = createServices(driver, decisions, undefined, client);
  });
  afterEach(async () => {
    await driver.close();
    await teardownHarness(h);
  });

  it('sends brand constraints on the content request without letting a caller drop them', async () => {
    const brand = h.services.brandAssets;
    await brand.add({ type: 'banned_word', label: 'best seller' });
    await brand.add({ type: 'tone', label: 'plainly' });

    const account = await h.services.accounts.create({ channel: 'sandbox-douyin', displayName: 'shop' });
    const product = await h.services.products.createProduct({
      title: 'Demo',
      channelAccountId: account.id,
      skus: [{ skuCode: 'SKU-1', specs: {}, price: 100, currency: 'CNY' }],
    });

    await h.services.publishing.submitListing({
      productId: product.id,
      channelAccountId: account.id,
      constraints: { banned: ['lowest price'] },
    });

    const sent = client.requests.at(-1)!;
    // Caller term plus brand term: union, so a request can tighten but never widen.
    expect(sent.constraints?.banned).toEqual(['lowest price', 'best seller'].sort());
    expect(sent.constraints?.brand).toEqual(['plainly']);
  });

  it('refuses a mismatched plan before spending a content call', async () => {
    const account = await h.services.accounts.create({ channel: 'sandbox-douyin', displayName: 'shop' });
    const product = await h.services.products.createProduct({
      title: 'Demo',
      channelAccountId: account.id,
      skus: [{ skuCode: 'SKU-1', specs: {}, price: 100, currency: 'CNY' }],
    });
    const otherProduct = await h.services.products.createProduct({
      title: 'Other',
      channelAccountId: account.id,
      skus: [{ skuCode: 'SKU-2', specs: {}, price: 100, currency: 'CNY' }],
    });
    const wrongSlot = await h.services.contentPlans.schedule({
      productId: otherProduct.id,
      channel: 'sandbox-douyin',
      contentType: 'detail',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    });

    await expect(
      h.services.publishing.submitListing({
        productId: product.id,
        channelAccountId: account.id,
        planId: wrongSlot.id,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    // Nothing was asked of the content base: the slot check runs first.
    expect(client.requests).toHaveLength(0);
    expect((await h.services.contentPlans.get(wrongSlot.id))?.status).toBe('scheduled');
  });

  it('consumes the slot only after the channel publish succeeds', async () => {
    const account = await h.services.accounts.create({ channel: 'sandbox-douyin', displayName: 'shop' });
    const product = await h.services.products.createProduct({
      title: 'Demo',
      channelAccountId: account.id,
      skus: [{ skuCode: 'SKU-1', specs: {}, price: 100, currency: 'CNY' }],
    });
    const slot = await h.services.contentPlans.schedule({
      productId: product.id,
      channel: 'sandbox-douyin',
      contentType: 'detail',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    });

    const submitted = await h.services.publishing.submitListing({
      productId: product.id,
      channelAccountId: account.id,
      planId: slot.id,
    });
    expect(submitted.status).toBe('awaiting_approval');
    // Held for approval means nothing was published, so the slot is untouched.
    expect((await h.services.contentPlans.get(slot.id))?.status).toBe('scheduled');

    const listed = await h.services.publishing.approveListing(submitted.decisionId, 'owner');
    expect(listed.status).toBe('listed');

    const after = await h.services.contentPlans.get(slot.id);
    expect(after?.status).toBe('consumed');
    expect(after?.contentId).toBe(listed.externalContentId);
  });

  it('does not fail a published listing when the slot was cancelled meanwhile, and records why', async () => {
    const account = await h.services.accounts.create({ channel: 'sandbox-douyin', displayName: 'shop' });
    const product = await h.services.products.createProduct({
      title: 'Demo',
      channelAccountId: account.id,
      skus: [{ skuCode: 'SKU-1', specs: {}, price: 100, currency: 'CNY' }],
    });
    const slot = await h.services.contentPlans.schedule({
      productId: product.id,
      channel: 'sandbox-douyin',
      contentType: 'detail',
      scheduledAt: '2026-01-01T00:00:00.000Z',
    });

    const submitted = await h.services.publishing.submitListing({
      productId: product.id,
      channelAccountId: account.id,
      planId: slot.id,
    });
    // Cancel while the approval is pending — exactly the race the plan exists to expose.
    await h.services.contentPlans.cancel(slot.id, 'schedule changed');

    const listed = await h.services.publishing.approveListing(submitted.decisionId, 'owner');
    expect(listed.status).toBe('listed');

    const skipped = await h.services.events.list({ eventType: 'content.plan.consume_skipped' });
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.refId).toBe(slot.id);
    expect(String(skipped[0]?.payload.contentId)).toBe(listed.externalContentId);
  });
});

describe('G7 HTTP surface', () => {
  let h: TestHarness;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    h = await setupHarness();
    app = createApp({ services: h.services });
  });
  afterEach(async () => teardownHarness(h));

  it('serves /content/roi as the report, not as a content id lookup', async () => {
    await h.services.contentPerformance.record({ contentId: 'c1', productId: 'p1', channel: 'ch', gmv: 100 });
    await h.services.contentCosts.record({ contentId: 'c1', productId: 'p1', channel: 'ch', costAmount: 40 });

    const res = await app.request('/api/v1/content/roi');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: { contentId: string; roi: number | null }[]; summary: unknown[] };
    expect(body.rows[0]).toMatchObject({ contentId: 'c1', roi: 1.5 });
    expect(body.summary).toHaveLength(1);

    // The generic id route still works for real content ids.
    const missing = await app.request('/api/v1/content/roi-2');
    expect(missing.status).toBe(404);
  });

  it('runs the plan, metrics and cost endpoints end to end', async () => {
    const create = await app.request('/api/v1/content/plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        productId: 'p1',
        channel: 'ch',
        contentType: 'post',
        scheduledAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    expect(create.status).toBe(201);
    const planId = ((await create.json()) as { plan: { id: string } }).plan.id;

    const due = await app.request('/api/v1/content/plan/due');
    expect(((await due.json()) as { plan: { id: string }[] }).plan.map((s) => s.id)).toEqual([planId]);

    const consume = await app.request(`/api/v1/content/plan/${planId}/consume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contentId: 'c-1' }),
    });
    expect(consume.status).toBe(200);

    const metric = await app.request('/api/v1/content/metrics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contentId: 'c-1', productId: 'p1', channel: 'ch', impressions: 10, clicks: 2 }),
    });
    expect(metric.status).toBe(201);

    const cost = await app.request('/api/v1/content/costs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contentId: 'c-1', productId: 'p1', channel: 'ch', costAmount: 5 }),
    });
    expect(cost.status).toBe(201);

    const metrics = await app.request('/api/v1/content/metrics');
    expect((await metrics.json()) as { summary: unknown[] }).toBeTruthy();
  });

  it('rejects an unknown brand asset type with the http error shape', async () => {
    const res = await app.request('/api/v1/content/brand-assets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'nope', label: 'x' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: { code: string }; code?: string };
    expect(body.error?.code ?? body.code).toBe('VALIDATION_FAILED');
  });
});

describe('G7 migration footprint', () => {
  it('adds no tables: content operations live in commerce_events', async () => {
    const driver = new SqliteDriver(':memory:');
    await migrateUp(driver);
    const tables = await driver.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    const names = tables.map((t) => t.name);
    for (const forbidden of ['brand_assets', 'content_plan', 'content_metrics', 'content_costs']) {
      expect(names).not.toContain(forbidden);
    }
    expect(names).toContain('commerce_events');
    await driver.close();
  });
});

describe('G8 copy compliance', () => {
  it('flags advertising-law terms in body and title with their offsets', () => {
    const result = checkCopy({ platform: 'douyin', title: '国家级好物', body: '这是全网最低的价格 #好物' });
    const banned = result.violations.filter((v) => v.type === 'banned');
    expect(banned.map((v) => v.match)).toEqual(['全网最低', '国家级']);
    expect(banned[0]).toMatchObject({ field: 'body', rule: '广告法极限词', span: [2, 6] });
    expect(banned[1]).toMatchObject({ field: 'title', rule: '广告法极限词', span: [0, 3] });
    expect(result.passed).toBe(false);
  });

  it('separates platform-specific terms from the national baseline', () => {
    const result = checkCopy({ platform: 'douyin', body: '加微信详聊 #好物' });
    expect(result.violations[0]).toMatchObject({ type: 'banned', match: '微信', rule: '平台违禁词' });
  });

  it('applies the platform length ceiling and the caller terms', () => {
    const longTitle = 'x'.repeat(PLATFORM_SPECS.xiaohongshu.titleMax + 1);
    const result = checkCopy({ platform: 'xiaohongshu', title: longTitle, body: '正文 #tag', extraBanned: ['自家禁词'] });
    expect(result.violations.some((v) => v.rule === '标题超长')).toBe(true);

    const withExtra = checkCopy({ body: '这里提到自家禁词', extraBanned: ['自家禁词'] });
    expect(withExtra.violations[0]).toMatchObject({ type: 'banned', match: '自家禁词' });
  });

  it('requires a hashtag where the platform requires one, and never complains on wechat', () => {
    const missing = checkCopy({ platform: 'douyin', body: '没有标签的正文' });
    expect(missing.violations.some((v) => v.rule === '缺少话题标签')).toBe(true);

    const wechat = checkCopy({ platform: 'wechat', body: '没有标签的正文' });
    expect(wechat.passed).toBe(true);
    expect(wechat.violations).toEqual([]);
  });

  it('counts an over-tagged body as one violation, not one per tag', () => {
    const tags = Array.from({ length: PLATFORM_SPECS.douyin.hashtag.max + 1 }, (_, i) => `#t${i}`).join(' ');
    const result = checkCopy({ platform: 'douyin', body: `正文 ${tags}` });
    const hashtag = result.violations.filter((v) => v.type === 'hashtag');
    expect(hashtag).toHaveLength(1);
    expect(hashtag[0]!.rule).toBe('话题标签超量');
  });

  it('maps channels to platforms and falls back to custom', () => {
    expect(platformForChannel('sandbox-douyin')).toBe('douyin');
    expect(platformForChannel('xiaohongshu-official')).toBe('xiaohongshu');
    expect(platformForChannel('wechat-mp')).toBe('wechat');
    expect(platformForChannel('sandbox-unknown')).toBe('custom');
  });

  // The five below mirror agent-world's own `platforms.test.ts` cases one for
  // one; the acceptance report relies on this correspondence, so keep them.
  it('ships all seven platform profiles with the source specs', () => {
    const ids = ['taobao', 'xiaohongshu', 'douyin', 'wechat', 'bilibili', 'zhihu', 'custom'] as const;
    for (const id of ids) {
      const spec = PLATFORM_SPECS[id];
      expect(spec.id).toBe(id);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.titleMax).toBeGreaterThan(0);
      expect(spec.bodyMax).toBeGreaterThan(0);
    }
    // Spot-check values that are easy to drift on.
    expect(PLATFORM_SPECS.taobao.titleMax).toBe(60);
    expect(PLATFORM_SPECS.zhihu.bodyMax).toBe(5000);
    expect(PLATFORM_SPECS.bilibili.hashtag.max).toBe(10);
    expect(PLATFORM_SPECS.taobao.bannedWords).toContain('包邮');
  });

  it('passes clean copy through untouched and reports the metrics', () => {
    const result = checkCopy({ platform: 'douyin', title: '干净的标题', body: '干净的正文 #好物' });
    expect(result.passed).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.sanitized).toBe(result.original);
    expect(result.metrics).toMatchObject({
      titleLength: 5,
      titleMax: 55,
      bodyLength: 9,
      bodyMax: 500,
      hashtagCount: 1,
      hashtagMax: 8,
    });
  });

  it('suggests the canned replacement rather than only naming the term', () => {
    const result = checkCopy({ platform: 'xiaohongshu', body: '这是最好的选择 #好物' });
    const hit = result.violations.find((v) => v.match === '最好');
    expect(hit?.suggest).toBe('优秀');
    // Every baseline term carries a canned replacement; only caller-supplied
    // terms fall back to the generic sentence.
    const rare = checkCopy({ platform: 'xiaohongshu', body: '极品好货 #好物' });
    expect(rare.violations.find((v) => v.match === '极品')?.suggest).toBe('精品');
    const own = checkCopy({ platform: 'xiaohongshu', body: '自家词好货 #好物', extraBanned: ['自家词'] });
    expect(own.violations.find((v) => v.match === '自家词')?.suggest).toBe('删除或替换「自家词」');
  });

  it('auto-fixes the body in place', () => {
    const result = checkCopy({ platform: 'xiaohongshu', body: '这是最好的产品 #好物' });
    expect(result.sanitized).toBe('这是优秀的产品 #好物');
    // The violation list still describes the original text.
    expect(result.violations.some((v) => v.match === '最好')).toBe(true);
  });

  it('fixes overlapping hits in one pass and leaves no broken characters', () => {
    // 「第一品牌」 and 「第一」 start at the same offset: the longer term must win,
    // or the rewrite cuts a fragment out of itself.
    const result = checkCopy({ platform: 'custom', body: '第一品牌好物' });
    expect(result.sanitized).toBe('知名品牌好物');
    expect(result.sanitized.includes('品牌品牌')).toBe(false);
    expect(result.violations.filter((v) => v.field === 'body').length).toBeGreaterThan(1);
  });

  it('never applies title spans to the body', () => {
    const result = checkCopy({
      platform: 'custom',
      title: '国家级好物',
      body: '干净的正文',
    });
    expect(result.sanitized).toBe('干净的正文');
    expect(result.sanitized.includes('领先好物')).toBe(false);
  });

  it('accepts caller terms as the source string form', () => {
    const result = checkCopy({ body: '含自家禁词一与自家禁词二', extraBanned: '自家禁词一, 自家禁词二' });
    expect(result.violations.filter((v) => v.type === 'banned').map((v) => v.match)).toEqual([
      '自家禁词一',
      '自家禁词二',
    ]);
  });

  it('projects the artifact shape downstream nodes consume', () => {
    const result = checkCopy({ platform: 'douyin', title: '国家级好物', body: '这是全网最低 #tag' });
    const artifact = complianceArtifact(result);
    expect(Object.keys(artifact).sort()).toEqual(['original', 'passed', 'sanitized', 'violations']);
    expect(artifact.passed).toBe(false);
  });

  it('carries the exact baseline terms from the source, not an approximation', () => {
    expect(AD_LAW_BANNED_WORDS).toHaveLength(38);
    expect(AD_LAW_BANNED_WORDS).toContain('国家级');
    expect(AD_LAW_BANNED_WORDS).toContain('中国名牌');
    // A term that was never in the baseline must not silently appear.
    expect(AD_LAW_BANNED_WORDS).not.toContain('包治百病');
  });
});

describe('G8 compliance in the publish path', () => {
  let h: TestHarness;
  let driver: SqliteDriver;
  let client: RecordingContentClient;

  beforeEach(async () => {
    h = await setupHarness();
    driver = new SqliteDriver(':memory:');
    await migrateUp(driver);
    // A body that fails the precheck, to prove the result is recorded.
    client = new RecordingContentClient({ title: '国家级好物', text: '这是全网最低的价格，且没有任何话题标签' });
    const decisions = new ZeusDecisionClient({ baseUrl: h.zeus.url, token: h.zeus.token });
    h.services = createServices(driver, decisions, undefined, client);
  });
  afterEach(async () => {
    await driver.close();
    await teardownHarness(h);
  });

  it('records the precheck result but does not block the publish', async () => {
    const account = await h.services.accounts.create({ channel: 'sandbox-douyin', displayName: 'shop' });
    const product = await h.services.products.createProduct({
      title: 'Demo',
      channelAccountId: account.id,
      skus: [{ skuCode: 'SKU-1', specs: {}, price: 100, currency: 'CNY' }],
    });

    const submitted = await h.services.publishing.submitListing({
      productId: product.id,
      channelAccountId: account.id,
    });

    // Not blocked: it still reaches the approval gate.
    expect(submitted.status).toBe('awaiting_approval');

    const checked = await h.services.events.list({ eventType: 'content.compliance.checked' });
    expect(checked).toHaveLength(1);
    expect(checked[0]?.payload).toMatchObject({ platform: 'douyin', passed: false });
    expect(Number(checked[0]?.payload.violationCount)).toBeGreaterThan(0);
    expect(checked[0]?.payload.violationTypes).toContain('banned');
  });

  it('serves the precheck over http for a channel or an explicit platform', async () => {
    const app = createApp({ services: h.services });
    const res = await app.request('/api/v1/content/compliance', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'sandbox-douyin', body: '国家级好物 #tag' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { compliance: { platform: string; passed: boolean; violations: unknown[] } };
    expect(body.compliance.platform).toBe('douyin');
    expect(body.compliance.passed).toBe(false);
    expect(body.compliance.violations).toHaveLength(1);
  });
});
