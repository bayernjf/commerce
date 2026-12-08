import { CommerceError } from '../util/errors.js';
import type { ContentPerformanceInput, ContentPerformanceRecord } from './content-performance.js';

/**
 * RPA metrics collection — read-only back-fill from a platform's creator
 * dashboard.
 *
 * Migrated from the source product's `server/src/rpa/*` (adapter.ts 47 lines,
 * index.ts 39 lines, plus its 4-case HTTP suite). The compliance boundary is
 * the whole point of that module and is kept verbatim: an adapter may only
 * **read** impressions/clicks/conversions/gmv, never publish. One adapter per
 * platform, and the caller injects the login state location.
 *
 * Two things this layer deliberately does not own, because the source did not
 * either: the browser (it imported Playwright — an adapter's `login` is free to
 * launch one, but nothing here depends on it) and any real platform selector
 * (the source shipped zero concrete adapters; `adapters/` was an empty
 * directory). The framework is the deliverable, not a fake Xiaohongshu scraper.
 *
 * Where this is stronger than the source:
 * - `RPA_MIN_INTERVAL_MS` was declared there and never read. Here a second
 *   collection for the same platform inside the interval is refused, so the
 *   throttle is real rather than decorative.
 * - Rows that cannot be mapped to a content id are reported back by name
 *   instead of turning into unknown rows or a silent partial write.
 */

/** Minimum gap between two collection calls for one platform. */
export const RPA_MIN_INTERVAL_MS = 3_000;

/**
 * Headful is the default for real collection: a headless browser is easier to
 * fingerprint. Not enforced here — an adapter decides — but stated once so the
 * reason is not lost.
 */
export const RPA_HEADLESS_DEFAULT = false;

/** One measurement read back from a platform dashboard. */
export interface FetchedMetric {
  /** Platform-side id, which is what a dashboard actually gives you. */
  externalContentId: string;
  impressions: number;
  clicks: number;
  conversions: number;
  gmv: number;
}

/** Read-only back-fill adapter. Never writes to the platform. */
export interface MetricsAdapter {
  readonly platform: string;
  /** Establish a session; the returned value is handed back to `fetchMetrics`. */
  login(stateFile: string, signal?: AbortSignal): Promise<unknown>;
  /** Read measurements recorded after `since` (epoch ms). */
  fetchMetrics(session: unknown, since: number, signal?: AbortSignal): Promise<FetchedMetric[]>;
}

const adapters = new Map<string, MetricsAdapter>();

export function registerMetricsAdapter(adapter: MetricsAdapter): void {
  adapters.set(adapter.platform, adapter);
}

export function getMetricsAdapter(platform: string): MetricsAdapter | undefined {
  return adapters.get(platform);
}

/** Registered platform ids, so a caller can tell "not registered" from "typo". */
export function listMetricsAdapters(): string[] {
  return [...adapters.keys()].sort();
}

/** Test seam: registration is process-global, and one suite must not leak. */
export function clearMetricsAdapters(): void {
  adapters.clear();
  lastCollectAt.clear();
}

const lastCollectAt = new Map<string, number>();

export interface CollectOptions {
  adapter: MetricsAdapter;
  /** Directory the login state file lives in (`<platform>-state.json`). */
  stateDir: string;
  since: number;
  signal?: AbortSignal;
  /** Clock injection, so the throttle can be tested without sleeping. */
  now?: () => number;
  minIntervalMs?: number;
}

/**
 * Log in and read metrics for one platform. The state file is per platform and
 * persisted by the adapter's `login`, so a QR scan is done once and reused.
 */
export async function collectMetrics(opts: CollectOptions): Promise<FetchedMetric[]> {
  const now = opts.now ?? Date.now;
  const minInterval = opts.minIntervalMs ?? RPA_MIN_INTERVAL_MS;
  const previous = lastCollectAt.get(opts.adapter.platform);
  if (previous !== undefined && now() - previous < minInterval) {
    throw new CommerceError(
      'RPA_RATE_LIMITED',
      `collect ${opts.adapter.platform} again after ${String(minInterval - (now() - previous))}ms`,
      true,
      { platform: opts.adapter.platform },
    );
  }
  lastCollectAt.set(opts.adapter.platform, now());

  const stateFile = `${opts.stateDir.replace(/\/$/, '')}/${opts.adapter.platform}-state.json`;
  const session = await opts.adapter.login(stateFile, opts.signal);
  return opts.adapter.fetchMetrics(session, opts.since, opts.signal);
}

/** Where fetched platform data should land, per external id. */
export interface RpaRowTarget {
  contentId?: string;
  productId: string;
  channel?: string;
}

export interface ResolveFetchedOptions {
  /** External platform id → local content target. */
  byExternalId?: Record<string, RpaRowTarget>;
  /** Fallbacks for a row that carries a contentId of its own. */
  defaults?: { productId?: string; channel?: string };
  /** Channel name when nothing else names one; the platform id by default. */
  platform: string;
}

export interface ResolvedRow {
  externalContentId: string;
  input: ContentPerformanceInput;
}

export interface ResolveFetchedResult {
  /** Rows that mapped cleanly, carrying the external id for reporting. */
  resolved: ResolvedRow[];
  /** Rows whose content target could not be determined, named by external id. */
  unresolved: string[];
}

/**
 * Map fetched rows onto `ContentPerformanceInput`. A row is either resolvable
 * (has a product id and a content id) or named in `unresolved` — never
 * silently dropped and never turned into a half-filled record.
 */
export function resolveFetchedMetrics(
  rows: readonly FetchedMetric[],
  opts: ResolveFetchedOptions,
): ResolveFetchedResult {
  const resolved: ResolvedRow[] = [];
  const unresolved: string[] = [];
  for (const row of rows) {
    const target = opts.byExternalId?.[row.externalContentId];
    const contentId = target?.contentId;
    const productId = target?.productId ?? opts.defaults?.productId;
    if (!contentId || !productId) {
      unresolved.push(row.externalContentId);
      continue;
    }
    resolved.push({
      externalContentId: row.externalContentId,
      input: {
        contentId,
        productId,
        channel: target?.channel ?? opts.defaults?.channel ?? opts.platform,
        impressions: row.impressions,
        clicks: row.clicks,
        conversions: row.conversions,
        gmv: row.gmv,
      },
    });
  }
  return { resolved, unresolved };
}

export interface CollectAndRecordOptions extends CollectOptions {
  byExternalId?: Record<string, RpaRowTarget>;
  defaults?: { productId?: string; channel?: string };
  /** Injection point: usually `ContentPerformanceService.record`. */
  record: (input: ContentPerformanceInput) => Promise<ContentPerformanceRecord>;
}

export interface CollectAndRecordResult {
  ok: true;
  platform: string;
  /** Adapter rows returned. */
  collected: number;
  /** Rows written as new measurements. */
  inserted: number;
  /** Rows skipped because no content target was known. */
  skipped: number;
  unresolved: string[];
  /** Rows that resolved but the store refused; the batch continues. */
  failed: Array<{ externalContentId?: string; message: string }>;
}

/**
 * Collect, map, and write back. One bad row does not abort the batch: its
 * message lands in `failed` and the rest still record, because a single
 * malformed dashboard row should not discard a whole day's numbers.
 */
export async function collectAndRecordMetrics(opts: CollectAndRecordOptions): Promise<CollectAndRecordResult> {
  const rows = await collectMetrics(opts);
  const { resolved, unresolved } = resolveFetchedMetrics(rows, {
    platform: opts.adapter.platform,
    ...(opts.byExternalId ? { byExternalId: opts.byExternalId } : {}),
    ...(opts.defaults ? { defaults: opts.defaults } : {}),
  });

  let inserted = 0;
  const failed: Array<{ externalContentId?: string; message: string }> = [];
  for (const row of resolved) {
    try {
      await opts.record(row.input);
      inserted += 1;
    } catch (error) {
      failed.push({
        externalContentId: row.externalContentId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    ok: true,
    platform: opts.adapter.platform,
    collected: rows.length,
    inserted,
    skipped: unresolved.length,
    unresolved,
    failed,
  };
}
