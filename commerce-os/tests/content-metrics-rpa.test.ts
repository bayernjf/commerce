import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupHarness, teardownHarness, type TestHarness } from './helpers/harness.js';
import { TEST_VERIFY_KEY, signTestCredential } from './helpers/service-identity.js';
import { createApp } from '../src/server.js';
import {
  RPA_MIN_INTERVAL_MS,
  clearMetricsAdapters,
  collectMetrics,
  getMetricsAdapter,
  listMetricsAdapters,
  registerMetricsAdapter,
  resolveFetchedMetrics,
  type FetchedMetric,
  type MetricsAdapter,
} from '../src/content/metrics-adapter.js';

/**
 * G7 B-2 — RPA read-back adapter.
 *
 * Case 1–4 mirror the source product's `api.content-metrics.test.ts` one for
 * one (unauthenticated 401, unregistered platform 404, registered adapter
 * writes through and reads back by platform, adapter login failure 502).
 * Case 5–8 are ours: rows with no content target are named rather than silently
 * dropped, the declared 3s throttle actually fires (the source never read its
 * own constant), one bad row does not discard the batch, and the mapping
 * function is covered directly.
 */

function makeAdapter(overrides: Partial<MetricsAdapter> & { rows?: FetchedMetric[] } = {}): MetricsAdapter {
  const rows = overrides.rows ?? [];
  return {
    platform: overrides.platform ?? 'test-platform',
    login: overrides.login ?? (async () => ({ session: true })),
    fetchMetrics: overrides.fetchMetrics ?? (async () => rows),
  };
}

describe('POST /api/v1/content/metrics/rpa', () => {
  let h: TestHarness;
  let app: ReturnType<typeof createApp>;
  let secured: ReturnType<typeof createApp>;

  beforeEach(async () => {
    clearMetricsAdapters();
    h = await setupHarness();
    app = createApp({ services: h.services });
    secured = createApp({ serviceIdentityVerifyKey: TEST_VERIFY_KEY, services: h.services });
  });
  afterEach(async () => {
    await teardownHarness(h);
    clearMetricsAdapters();
  });

  it('rejects an unauthenticated call when the bearer guard is configured', async () => {
    const res = await secured.request('/api/v1/content/metrics/rpa', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'test-platform' }),
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UNAUTHORIZED');

    // With the write scope it passes the guard and reaches the handler.
    registerMetricsAdapter(makeAdapter({ rows: [] }));
    const withToken = await secured.request('/api/v1/content/metrics/rpa', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${signTestCredential(['commerce-os:content:write'])}`,
      },
      body: JSON.stringify({ platform: 'test-platform' }),
    });
    expect(withToken.status).toBe(200);
  });

  it('answers 404 for a platform with no registered adapter, naming it', async () => {
    const res = await app.request('/api/v1/content/metrics/rpa', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'nope' }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string; message: string } };
    // Shape difference from the source (flat `error: "unknown_platform"`):
    // commerce-os has one error envelope, so the code carries it.
    expect(body.error.code).toBe('RPA_PLATFORM_UNKNOWN');
    expect(body.error.message).toContain('unknown_platform: nope');
  });

  it('collects through a registered adapter, passes `since` and the state dir, and reads back by platform', async () => {
    const seen: { stateFile: string | null; since: number | null } = { stateFile: null, since: null };
    const adapter = makeAdapter({
      login: async (stateFile) => {
        seen.stateFile = stateFile;
        return { cookie: 'x' };
      },
      fetchMetrics: async (_session, since) => {
        seen.since = since;
        return [
          { externalContentId: 'x-1', impressions: 500, clicks: 20, conversions: 2, gmv: 100 },
          { externalContentId: 'x-2', impressions: 300, clicks: 10, conversions: 1, gmv: 60 },
        ];
      },
    });
    registerMetricsAdapter(adapter);

    const res = await app.request('/api/v1/content/metrics/rpa', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platform: 'test-platform',
        since: 1_700_000_000_000,
        byExternalId: {
          'x-1': { contentId: 'c-1', productId: 'p-1' },
          'x-2': { contentId: 'c-2', productId: 'p-1' },
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; collected: number; inserted: number; skipped: number };
    expect(body.ok).toBe(true);
    expect(body.collected).toBe(2);
    expect(body.inserted).toBe(2);
    expect(body.skipped).toBe(0);
    expect(seen.since).toBe(1_700_000_000_000);
    expect(seen.stateFile ?? '').toContain('rpa-state');
    expect(seen.stateFile ?? '').toContain('test-platform-state.json');

    // The measurements are readable through the ordinary read surface, which is
    // the point of writing them back at all.
    const read = await app.request('/api/v1/content/metrics?groupBy=platform');
    expect(read.status).toBe(200);
    const summary = (await read.json()) as { summary: { channel: string; impressions: number }[] };
    const row = summary.summary.find((entry) => entry.channel === 'test-platform');
    expect(row?.impressions).toBe(800);
  });

  it('answers 502 with the adapter message when login throws', async () => {
    registerMetricsAdapter(
      makeAdapter({
        login: async () => {
          throw new Error('dashboard said no');
        },
      }),
    );
    const res = await app.request('/api/v1/content/metrics/rpa', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'test-platform' }),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { code: string; message: string; retryable: boolean } };
    expect(body.error.code).toBe('RPA_COLLECT_FAILED');
    expect(body.error.message).toContain('dashboard said no');
    expect(body.error.retryable).toBe(true);
  });

  it('names rows it cannot map instead of writing half-filled measurements', async () => {
    registerMetricsAdapter(
      makeAdapter({
        rows: [
          { externalContentId: 'known', impressions: 10, clicks: 1, conversions: 0, gmv: 0 },
          { externalContentId: 'orphan', impressions: 20, clicks: 2, conversions: 0, gmv: 0 },
        ],
      }),
    );
    const res = await app.request('/api/v1/content/metrics/rpa', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platform: 'test-platform',
        byExternalId: { known: { contentId: 'c-1', productId: 'p-1' } },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { collected: number; inserted: number; skipped: number; unresolved: string[] };
    expect(body.collected).toBe(2);
    expect(body.inserted).toBe(1);
    expect(body.skipped).toBe(1);
    expect(body.unresolved).toEqual(['orphan']);
  });

  it('keeps the batch going when one row is refused, and reports which', async () => {
    const rows: FetchedMetric[] = [
      { externalContentId: 'bad', impressions: -1, clicks: 0, conversions: 0, gmv: 0 },
      { externalContentId: 'good', impressions: 5, clicks: 1, conversions: 0, gmv: 0 },
    ];
    registerMetricsAdapter(makeAdapter({ rows }));
    const res = await app.request('/api/v1/content/metrics/rpa', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platform: 'test-platform',
        byExternalId: {
          bad: { contentId: 'c-bad', productId: 'p-1' },
          good: { contentId: 'c-good', productId: 'p-1' },
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { inserted: number; failed: { externalContentId?: string }[] };
    expect(body.inserted).toBe(1);
    expect(body.failed).toHaveLength(1);
    expect(body.failed[0]?.externalContentId).toBe('bad');
  });

  it('refuses a second collection for the same platform inside the throttle window', async () => {
    registerMetricsAdapter(makeAdapter({ rows: [] }));
    const clock = { now: 1_000 };
    const opts = { adapter: getMetricsAdapter('test-platform')!, stateDir: '/tmp/rpa-state', since: 0, now: () => clock.now };
    await collectMetrics(opts);
    clock.now += RPA_MIN_INTERVAL_MS - 1;
    await expect(collectMetrics(opts)).rejects.toMatchObject({ code: 'RPA_RATE_LIMITED' });
    clock.now += 1;
    await expect(collectMetrics(opts)).resolves.toEqual([]);
  });
});

describe('resolveFetchedMetrics', () => {
  const rows: FetchedMetric[] = [
    { externalContentId: 'a', impressions: 1, clicks: 0, conversions: 0, gmv: 0 },
  ];

  it('defaults the channel to the platform and carries the mapping through', () => {
    const out = resolveFetchedMetrics(rows, {
      platform: 'douyin',
      byExternalId: { a: { contentId: 'c-1', productId: 'p-1' } },
    });
    expect(out.unresolved).toEqual([]);
    expect(out.resolved[0]?.input).toMatchObject({ contentId: 'c-1', productId: 'p-1', channel: 'douyin' });
  });

  it('marks a row unresolved when the target has no content id or product id', () => {
    const noProduct = resolveFetchedMetrics(rows, {
      platform: 'douyin',
      byExternalId: { a: { contentId: 'c-1', productId: '' } },
    });
    expect(noProduct.unresolved).toEqual(['a']);
    const none = resolveFetchedMetrics(rows, { platform: 'douyin' });
    expect(none.unresolved).toEqual(['a']);
    expect(none.resolved).toEqual([]);
  });

  it('exposes the registry it was given', () => {
    const adapter = makeAdapter({ platform: 'bilibili' });
    registerMetricsAdapter(adapter);
    expect(listMetricsAdapters()).toEqual(['bilibili']);
    registerMetricsAdapter(makeAdapter({ platform: 'bilibili', login: vi.fn() }));
    // Last registration wins, as in the source: one adapter per platform.
    expect(getMetricsAdapter('bilibili')?.login).toBeInstanceOf(Function);
    clearMetricsAdapters();
    expect(getMetricsAdapter('bilibili')).toBeUndefined();
  });
});
