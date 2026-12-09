import type { EventLog, CommerceEvent } from '../storage/event-log.js';
import { newId } from '../util/ids.js';
import { CommerceError } from '../util/errors.js';

/**
 * Content schedule (G7). One row per intended publication slot: what product,
 * on which channel, as what kind of content, and when.
 *
 * Its real consumer is the publishing path: `submitListing` accepts a
 * `planId`, and only a successful publish consumes the slot — an approval
 * that never reaches the channel must not burn the schedule. `due()` is the
 * other reader: "which slots are past their time and still unsent".
 *
 * Stored as events in the local audit trail; no table, no migration.
 */
export type ContentPlanStatus = 'scheduled' | 'consumed' | 'cancelled';

export interface ContentPlanSlot {
  id: string;
  productId: string;
  channel: string;
  contentType: 'detail' | 'post' | 'short_video_script' | 'qa';
  title?: string;
  /** ISO timestamp; when the slot is meant to go out. */
  scheduledAt: string;
  status: ContentPlanStatus;
  /** Channel-side content id, present once consumed. */
  contentId?: string;
  consumedAt?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ContentPlanInput {
  productId: string;
  channel: string;
  contentType: ContentPlanSlot['contentType'];
  scheduledAt: string;
  title?: string;
  note?: string;
}

const CONTENT_TYPES: readonly ContentPlanSlot['contentType'][] = [
  'detail',
  'post',
  'short_video_script',
  'qa',
];

const EVENT_SCHEDULED = 'content.plan.scheduled';
const EVENT_CONSUMED = 'content.plan.consumed';
const EVENT_CANCELLED = 'content.plan.cancelled';

function assertInput(input: ContentPlanInput): void {
  for (const field of ['productId', 'channel', 'scheduledAt'] as const) {
    const value = input[field];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new CommerceError('VALIDATION_FAILED', `content plan ${field} is required`);
    }
  }
  if (!CONTENT_TYPES.includes(input.contentType)) {
    throw new CommerceError('VALIDATION_FAILED', `unknown content type: ${String(input.contentType)}`);
  }
  const at = Date.parse(input.scheduledAt);
  if (Number.isNaN(at)) {
    throw new CommerceError('VALIDATION_FAILED', `scheduledAt is not a timestamp: ${input.scheduledAt}`);
  }
}

export class ContentPlanService {
  constructor(private readonly events: EventLog) {}

  async schedule(input: ContentPlanInput): Promise<ContentPlanSlot> {
    assertInput(input);
    const id = newId('plan', `${input.productId}-${input.channel}`);
    const createdAt = new Date().toISOString();
    const slot: ContentPlanSlot = {
      id,
      productId: input.productId,
      channel: input.channel,
      contentType: input.contentType,
      ...(input.title !== undefined ? { title: input.title } : {}),
      scheduledAt: new Date(Date.parse(input.scheduledAt)).toISOString(),
      status: 'scheduled',
      ...(input.note !== undefined ? { note: input.note } : {}),
      createdAt,
      updatedAt: createdAt,
    };
    await this.events.record({
      eventType: EVENT_SCHEDULED,
      refType: 'content_plan',
      refId: id,
      payload: {
        productId: slot.productId,
        channel: slot.channel,
        contentType: slot.contentType,
        scheduledAt: slot.scheduledAt,
        ...(slot.title !== undefined ? { title: slot.title } : {}),
        ...(slot.note !== undefined ? { note: slot.note } : {}),
      },
    });
    return slot;
  }

  /**
   * Mark a slot as published. Only `scheduled` slots can be consumed: a
   * cancelled or already-consumed slot is a conflict, not a silent no-op,
   * because two publishes landing on one slot is exactly the mistake this
   * service exists to catch.
   */
  async consume(planId: string, contentId: string): Promise<ContentPlanSlot> {
    if (typeof contentId !== 'string' || contentId.trim() === '') {
      throw new CommerceError('VALIDATION_FAILED', 'contentId is required to consume a plan slot');
    }
    const slot = await this.requireSlot(planId);
    if (slot.status !== 'scheduled') {
      throw new CommerceError('CONFLICT', `content plan ${planId} is ${slot.status}`, false, {
        planId,
        status: slot.status,
      });
    }
    const at = new Date().toISOString();
    await this.events.record({
      eventType: EVENT_CONSUMED,
      refType: 'content_plan',
      refId: planId,
      payload: { contentId, consumedAt: at },
    });
    return { ...slot, status: 'consumed', contentId, consumedAt: at, updatedAt: at };
  }

  async cancel(planId: string, reason?: string): Promise<ContentPlanSlot> {
    const slot = await this.requireSlot(planId);
    if (slot.status !== 'scheduled') {
      throw new CommerceError('CONFLICT', `content plan ${planId} is ${slot.status}`, false, {
        planId,
        status: slot.status,
      });
    }
    const at = new Date().toISOString();
    await this.events.record({
      eventType: EVENT_CANCELLED,
      refType: 'content_plan',
      refId: planId,
      payload: { cancelledAt: at, ...(reason !== undefined ? { reason } : {}) },
    });
    return { ...slot, status: 'cancelled', updatedAt: at };
  }

  /** Public lookup so the publishing path can validate a slot before spending a content call. */
  async get(planId: string): Promise<ContentPlanSlot | undefined> {
    return this.read().get(planId);
  }

  /** Read-side delegation: one object serves both writers and readers. */
  async list(filter?: { channel?: string; status?: ContentPlanStatus }): Promise<ContentPlanSlot[]> {
    return this.read().list(filter);
  }

  async due(now?: Date): Promise<ContentPlanSlot[]> {
    return this.read().due(now);
  }

  private read(): ContentPlanReadModel {
    return new ContentPlanReadModel(this.events);
  }

  private async requireSlot(planId: string): Promise<ContentPlanSlot> {
    const slot = await new ContentPlanReadModel(this.events).get(planId);
    if (!slot) {
      throw new CommerceError('NOT_FOUND', `content plan not found: ${planId}`, false, { planId });
    }
    return slot;
  }
}

/** Read-only projection over scheduled/consumed/cancelled events. */
export class ContentPlanReadModel {
  constructor(private readonly events: EventLog) {}

  async list(filter?: { channel?: string; status?: ContentPlanStatus }): Promise<ContentPlanSlot[]> {
    const [scheduled, consumed, cancelled] = await Promise.all([
      this.events.list({ eventType: EVENT_SCHEDULED }),
      this.events.list({ eventType: EVENT_CONSUMED }),
      this.events.list({ eventType: EVENT_CANCELLED }),
    ]);
    const slots = foldSlots(scheduled, consumed, cancelled);
    return slots
      .filter((s) => filter?.channel === undefined || s.channel === filter.channel)
      .filter((s) => filter?.status === undefined || s.status === filter.status)
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || a.id.localeCompare(b.id));
  }

  async get(id: string): Promise<ContentPlanSlot | undefined> {
    const all = await this.list();
    return all.find((s) => s.id === id);
  }

  /**
   * Slots whose time has passed and that were never sent. This is the reader
   * that makes the plan useful: an overdue scheduled slot is a missed
   * publication, not a harmless draft.
   */
  async due(now: Date = new Date()): Promise<ContentPlanSlot[]> {
    const at = now.getTime();
    const scheduled = await this.list({ status: 'scheduled' });
    return scheduled.filter((s) => Date.parse(s.scheduledAt) <= at);
  }
}

function foldSlots(
  scheduled: CommerceEvent[],
  consumed: CommerceEvent[],
  cancelled: CommerceEvent[],
): ContentPlanSlot[] {
  const slots = new Map<string, ContentPlanSlot>();
  for (const e of scheduled) {
    const id = e.refId ?? (typeof e.payload.id === 'string' ? e.payload.id : '');
    if (id === '') continue;
    const p = e.payload;
    const contentType = p.contentType;
    if (typeof contentType !== 'string' || !CONTENT_TYPES.includes(contentType as ContentPlanSlot['contentType'])) {
      continue;
    }
    if (typeof p.productId !== 'string' || typeof p.channel !== 'string' || typeof p.scheduledAt !== 'string') {
      continue;
    }
    slots.set(id, {
      id,
      productId: p.productId,
      channel: p.channel,
      contentType: contentType as ContentPlanSlot['contentType'],
      ...(typeof p.title === 'string' ? { title: p.title } : {}),
      scheduledAt: p.scheduledAt,
      status: 'scheduled',
      ...(typeof p.note === 'string' ? { note: p.note } : {}),
      createdAt: e.createdAt,
      updatedAt: e.createdAt,
    });
  }
  for (const e of consumed) {
    const slot = slots.get(e.refId ?? '');
    if (!slot || slot.status !== 'scheduled') continue;
    slots.set(slot.id, {
      ...slot,
      status: 'consumed',
      ...(typeof e.payload.contentId === 'string' ? { contentId: e.payload.contentId } : {}),
      ...(typeof e.payload.consumedAt === 'string' ? { consumedAt: e.payload.consumedAt } : {}),
      updatedAt: e.createdAt,
    });
  }
  for (const e of cancelled) {
    const slot = slots.get(e.refId ?? '');
    if (!slot || slot.status !== 'scheduled') continue;
    slots.set(slot.id, { ...slot, status: 'cancelled', updatedAt: e.createdAt });
  }
  return Array.from(slots.values());
}
