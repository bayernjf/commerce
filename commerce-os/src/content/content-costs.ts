import type { EventLog, CommerceEvent } from '../storage/event-log.js';
import { newId } from '../util/ids.js';
import { CommerceError } from '../util/errors.js';

/**
 * Content production cost (G7, agent-world `content_costs`). One record is
 * "this content cost this much to make": model tokens, human editing time,
 * asset licences. Several records per content are summed, unlike performance
 * snapshots where the latest wins.
 *
 * Deliberately stores no ROI column: ROI is a function of cost and return, and
 * duplicating it here would let the two disagree. `ContentRoiReadModel`
 * computes it from both sides.
 */
export interface ContentCostRecord {
  id: string;
  contentId: string;
  productId: string;
  channel: string;
  costAmount: number;
  currency: string;
  capturedAt: string;
  note?: string;
}

export interface ContentCostInput {
  contentId: string;
  productId: string;
  channel: string;
  costAmount: number;
  currency?: string;
  capturedAt?: string;
  note?: string;
}

export interface ContentCostTotal {
  contentId: string;
  productId: string;
  channel: string;
  currency: string;
  costAmount: number;
  /** Number of cost records folded into this total. */
  entries: number;
}

const EVENT_RECORDED = 'content.cost.recorded';

function assertInput(input: ContentCostInput): void {
  for (const field of ['contentId', 'productId', 'channel'] as const) {
    if (typeof input[field] !== 'string' || input[field].trim() === '') {
      throw new CommerceError('VALIDATION_FAILED', `content cost ${field} is required`);
    }
  }
  if (typeof input.costAmount !== 'number' || !Number.isFinite(input.costAmount) || input.costAmount < 0) {
    throw new CommerceError('VALIDATION_FAILED', 'costAmount must be a non-negative number');
  }
  if (input.currency !== undefined && input.currency.trim() === '') {
    throw new CommerceError('VALIDATION_FAILED', 'cost currency must not be blank');
  }
  if (input.capturedAt !== undefined && Number.isNaN(Date.parse(input.capturedAt))) {
    throw new CommerceError('VALIDATION_FAILED', `capturedAt is not a timestamp: ${input.capturedAt}`);
  }
}

export class ContentCostService {
  constructor(private readonly events: EventLog) {}

  private read(): ContentCostReadModel {
    return new ContentCostReadModel(this.events);
  }

  async list(filter?: { channel?: string; contentId?: string }): Promise<ContentCostRecord[]> {
    return this.read().list(filter);
  }

  async byContent(): Promise<ContentCostTotal[]> {
    return this.read().byContent();
  }

  async record(input: ContentCostInput): Promise<ContentCostRecord> {
    assertInput(input);
    const row: ContentCostRecord = {
      id: newId('cost', input.contentId),
      contentId: input.contentId,
      productId: input.productId,
      channel: input.channel,
      costAmount: input.costAmount,
      currency: input.currency ?? 'CNY',
      capturedAt:
        input.capturedAt !== undefined ? new Date(Date.parse(input.capturedAt)).toISOString() : new Date().toISOString(),
      ...(input.note !== undefined ? { note: input.note } : {}),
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
        costAmount: row.costAmount,
        currency: row.currency,
        capturedAt: row.capturedAt,
        ...(row.note !== undefined ? { note: row.note } : {}),
      },
    });
    return row;
  }
}

/** Read-only projection over `content.cost.recorded`. */
export class ContentCostReadModel {
  constructor(private readonly events: EventLog) {}

  async list(filter?: { channel?: string; contentId?: string }): Promise<ContentCostRecord[]> {
    const events = await this.events.list({ eventType: EVENT_RECORDED });
    const rows = events
      .map((e) => mapRecord(e))
      .filter((r): r is ContentCostRecord => r !== undefined);
    return rows
      .filter((r) => filter?.channel === undefined || r.channel === filter.channel)
      .filter((r) => filter?.contentId === undefined || r.contentId === filter.contentId)
      .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt) || a.id.localeCompare(b.id));
  }

  /**
   * Totals grouped by content **and currency**. Two currencies on one content
   * produce two rows rather than a nonsensical sum; callers pick the basis
   * they report in, exactly like the dashboard's single-currency rule.
   */
  async byContent(): Promise<ContentCostTotal[]> {
    const totals = new Map<string, ContentCostTotal>();
    for (const row of await this.list()) {
      const key = `${row.contentId}\u0000${row.currency}`;
      const acc = totals.get(key) ?? {
        contentId: row.contentId,
        productId: row.productId,
        channel: row.channel,
        currency: row.currency,
        costAmount: 0,
        entries: 0,
      };
      acc.costAmount += row.costAmount;
      acc.entries += 1;
      totals.set(key, acc);
    }
    return Array.from(totals.values())
      .map((t) => ({ ...t, costAmount: round2(t.costAmount) }))
      .sort((a, b) => a.contentId.localeCompare(b.contentId) || a.currency.localeCompare(b.currency));
  }
}

function mapRecord(e: CommerceEvent): ContentCostRecord | undefined {
  const p = e.payload;
  if (typeof p.contentId !== 'string' || typeof p.channel !== 'string') return undefined;
  if (typeof p.costAmount !== 'number' || !Number.isFinite(p.costAmount) || p.costAmount < 0) return undefined;
  return {
    id: typeof p.id === 'string' ? p.id : e.id,
    contentId: p.contentId,
    productId: typeof p.productId === 'string' ? p.productId : '',
    channel: p.channel,
    costAmount: p.costAmount,
    currency: typeof p.currency === 'string' ? p.currency : 'CNY',
    capturedAt: typeof p.capturedAt === 'string' ? p.capturedAt : e.createdAt,
    ...(typeof p.note === 'string' ? { note: p.note } : {}),
  };
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
