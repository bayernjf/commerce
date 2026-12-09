import type { EventLog, CommerceEvent } from '../storage/event-log.js';
import { newId } from '../util/ids.js';
import { CommerceError } from '../util/errors.js';

/**
 * Content performance snapshots (G7, agent-world `content_metrics`). One
 * record is a measurement of one published content at one moment; several
 * records per content are normal (day 1, day 7), and readers take the latest.
 *
 * Real consumers: `ContentRoiReadModel` (cost vs. return per content) and the
 * `GET /api/v1/content/report` channel summary. Naming deliberately avoids
 * `ContentMetrics`, which already exists in the dashboard as "how many pieces
 * were published" — a different question.
 */
export interface ContentPerformanceRecord {
  id: string;
  contentId: string;
  productId: string;
  channel: string;
  impressions: number;
  clicks: number;
  conversions: number;
  /** Gross merchandise value attributed to this content, in `currency`. */
  gmv: number;
  adSpend: number;
  currency: string;
  recordedAt: string;
}

export interface ContentPerformanceInput {
  contentId: string;
  productId: string;
  channel: string;
  recordedAt?: string;
  impressions?: number;
  clicks?: number;
  conversions?: number;
  gmv?: number;
  adSpend?: number;
  currency?: string;
}

const EVENT_RECORDED = 'content.metric.recorded';
const NUMERIC_FIELDS = ['impressions', 'clicks', 'conversions', 'gmv', 'adSpend'] as const;

function assertInput(input: ContentPerformanceInput): void {
  for (const field of ['contentId', 'productId', 'channel'] as const) {
    if (typeof input[field] !== 'string' || input[field].trim() === '') {
      throw new CommerceError('VALIDATION_FAILED', `content performance ${field} is required`);
    }
  }
  if (input.recordedAt !== undefined && Number.isNaN(Date.parse(input.recordedAt))) {
    throw new CommerceError('VALIDATION_FAILED', `recordedAt is not a timestamp: ${input.recordedAt}`);
  }
  for (const field of NUMERIC_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new CommerceError('VALIDATION_FAILED', `content performance ${field} must be a non-negative number`);
    }
  }
}

export class ContentPerformanceService {
  constructor(private readonly events: EventLog) {}

  private read(): ContentPerformanceReadModel {
    return new ContentPerformanceReadModel(this.events);
  }

  async list(filter?: { channel?: string; contentId?: string }): Promise<ContentPerformanceRecord[]> {
    return this.read().list(filter);
  }

  async latestByContent(): Promise<ContentPerformanceRecord[]> {
    return this.read().latestByContent();
  }

  async summarizeByChannel(): Promise<ChannelPerformanceSummary[]> {
    return this.read().summarizeByChannel();
  }

  async record(input: ContentPerformanceInput): Promise<ContentPerformanceRecord> {
    assertInput(input);
    const row: ContentPerformanceRecord = {
      id: newId('metric', input.contentId),
      contentId: input.contentId,
      productId: input.productId,
      channel: input.channel,
      impressions: input.impressions ?? 0,
      clicks: input.clicks ?? 0,
      conversions: input.conversions ?? 0,
      gmv: input.gmv ?? 0,
      adSpend: input.adSpend ?? 0,
      currency: input.currency ?? 'CNY',
      recordedAt:
        input.recordedAt !== undefined ? new Date(Date.parse(input.recordedAt)).toISOString() : new Date().toISOString(),
    };
    await this.events.record({
      eventType: EVENT_RECORDED,
      refType: 'content',
      refId: row.contentId,
      payload: {
        id: row.id,
        contentId: row.contentId,
        productId: row.productId,
        channel: row.channel,
        impressions: row.impressions,
        clicks: row.clicks,
        conversions: row.conversions,
        gmv: row.gmv,
        adSpend: row.adSpend,
        currency: row.currency,
        recordedAt: row.recordedAt,
      },
    });
    return row;
  }
}

export interface ChannelPerformanceSummary {
  channel: string;
  /** Pieces of content with at least one measurement. */
  contentCount: number;
  impressions: number;
  clicks: number;
  conversions: number;
  gmv: number;
  adSpend: number;
  /** Null when impressions are 0: an undefined rate is not zero. */
  ctr: number | null;
  /** Null when clicks are 0. */
  cvr: number | null;
}

/** Read-only projection over `content.metric.recorded`. */
export class ContentPerformanceReadModel {
  constructor(private readonly events: EventLog) {}

  async list(filter?: { channel?: string; contentId?: string }): Promise<ContentPerformanceRecord[]> {
    const events = await this.events.list({ eventType: EVENT_RECORDED });
    const rows = events
      .map((e) => mapRecord(e))
      .filter((r): r is ContentPerformanceRecord => r !== undefined);
    return rows
      .filter((r) => filter?.channel === undefined || r.channel === filter.channel)
      .filter((r) => filter?.contentId === undefined || r.contentId === filter.contentId)
      .sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.id.localeCompare(b.id));
  }

  /** Latest measurement per content id, which is what every reader wants. */
  async latestByContent(): Promise<ContentPerformanceRecord[]> {
    const latest = new Map<string, ContentPerformanceRecord>();
    for (const row of await this.list()) {
      const prior = latest.get(row.contentId);
      if (!prior || Date.parse(row.recordedAt) >= Date.parse(prior.recordedAt)) latest.set(row.contentId, row);
    }
    return Array.from(latest.values());
  }

  async summarizeByChannel(): Promise<ChannelPerformanceSummary[]> {
    const byChannel = new Map<string, ChannelPerformanceSummary>();
    for (const row of await this.latestByContent()) {
      const acc = byChannel.get(row.channel) ?? {
        channel: row.channel,
        contentCount: 0,
        impressions: 0,
        clicks: 0,
        conversions: 0,
        gmv: 0,
        adSpend: 0,
        ctr: null,
        cvr: null,
      };
      acc.contentCount += 1;
      acc.impressions += row.impressions;
      acc.clicks += row.clicks;
      acc.conversions += row.conversions;
      acc.gmv += row.gmv;
      acc.adSpend += row.adSpend;
      byChannel.set(row.channel, acc);
    }
    return Array.from(byChannel.values())
      .map((acc) => ({
        ...acc,
        gmv: round2(acc.gmv),
        adSpend: round2(acc.adSpend),
        ctr: acc.impressions > 0 ? round4(acc.clicks / acc.impressions) : null,
        cvr: acc.clicks > 0 ? round4(acc.conversions / acc.clicks) : null,
      }))
      .sort((a, b) => a.channel.localeCompare(b.channel));
  }
}

function mapRecord(e: CommerceEvent): ContentPerformanceRecord | undefined {
  const p = e.payload;
  if (typeof p.contentId !== 'string' || typeof p.channel !== 'string') return undefined;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    id: typeof p.id === 'string' ? p.id : e.id,
    contentId: p.contentId,
    productId: typeof p.productId === 'string' ? p.productId : '',
    channel: p.channel,
    impressions: num(p.impressions),
    clicks: num(p.clicks),
    conversions: num(p.conversions),
    gmv: num(p.gmv),
    adSpend: num(p.adSpend),
    currency: typeof p.currency === 'string' ? p.currency : 'CNY',
    recordedAt: typeof p.recordedAt === 'string' ? p.recordedAt : e.createdAt,
  };
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10000) / 10000;
