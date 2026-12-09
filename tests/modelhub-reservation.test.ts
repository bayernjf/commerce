// W7-1 model-hub reservation: the opt-in wiring plus the usage-report
// observer. The observer exists because the kit swallows report failures by
// design; without it a rejected report (4xx) leaves no trace anywhere, which
// is exactly how loom reported nothing for two rounds.
//
// Lives under tests/ because vitest only includes tests/**/*.test.ts; the
// co-located src/modelhub/reservation.test.ts is never executed.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createReservedModelKit,
  formatUsageReportFailure,
  ModelHubNotOptedIn,
  readModelHubReservation,
  usageReportRejected,
} from '../src/modelhub/reservation.js';

describe('readModelHubReservation', () => {
  it('defaults to off with no env', () => {
    const r = readModelHubReservation({});
    expect(r.configured).toBe(false);
    expect(r.projectSlug).toBe('growth-os');
  });

  it('turns on only when both url and token are present', () => {
    expect(readModelHubReservation({ MODEL_HUB_URL: 'http://hub:8791' }).configured).toBe(false);
    expect(
      readModelHubReservation({
        MODEL_HUB_URL: 'http://hub:8791',
        MODEL_HUB_TOKEN: 't',
      }).configured,
    ).toBe(true);
  });

  it('honors the kill switch even when fully configured', () => {
    for (const off of ['1', 'true', 'YES', 'on']) {
      expect(
        readModelHubReservation({
          MODEL_HUB_URL: 'http://hub:8791',
          MODEL_HUB_TOKEN: 't',
          MODEL_HUB_DISABLED: off,
        }).configured,
      ).toBe(false);
    }
  });
});

describe('usage report failure classification', () => {
  it('treats a 4xx as rejected (our bug), not transport', () => {
    expect(usageReportRejected('usage report failed: HTTP 400')).toBe(true);
    expect(usageReportRejected('usage report failed: HTTP 401')).toBe(true);
    expect(usageReportRejected('usage report failed: HTTP 422')).toBe(true);
  });

  it('keeps 5xx and network errors as transport failures', () => {
    expect(usageReportRejected('usage report failed: HTTP 500')).toBe(false);
    expect(usageReportRejected('usage report failed: HTTP 503')).toBe(false);
    expect(usageReportRejected('fetch failed')).toBe(false);
    expect(usageReportRejected('usage report network error')).toBe(false);
  });

  it('labels the two outcomes differently so a log grep can tell them apart', () => {
    expect(formatUsageReportFailure('usage report failed: HTTP 400')).toContain('REJECTED');
    expect(formatUsageReportFailure('usage report failed: HTTP 503')).not.toContain('REJECTED');
  });
});

describe('createReservedModelKit', () => {
  it('fails closed when the reservation is off', async () => {
    await expect(createReservedModelKit(readModelHubReservation({}), {})).rejects.toBeInstanceOf(
      ModelHubNotOptedIn,
    );
  });

  it('builds a kit when opted in, without touching the network', async () => {
    const cachePath = join(mkdtempSync(join(tmpdir(), 'gos-hub-')), 'cache.json');
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.endsWith('/pub/v1/models')) throw new Error('unexpected url ' + url);
      return new Response(
        JSON.stringify({
          project: 'growth-os',
          revision: 1,
          fetched_at: '2026-10-28T00:00:00Z',
          models: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const kit = await createReservedModelKit(
      readModelHubReservation({
        MODEL_HUB_URL: 'http://hub:8791',
        MODEL_HUB_TOKEN: 'secret',
        MODEL_HUB_CACHE_PATH: cachePath,
      }),
      // The token is read from env, not from the reservation (fail-closed guard).
      { MODEL_HUB_TOKEN: 'secret' },
      fakeFetch,
    );
    expect(kit.revision).toBe(1);
    expect(kit.list()).toEqual([]);
  });
});
