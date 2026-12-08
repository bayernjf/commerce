import type { EventLog, CommerceEvent } from '../storage/event-log.js';
import { newId } from '../util/ids.js';
import { CommerceError } from '../util/errors.js';

/**
 * Brand asset library (G7). Assets are facts about the brand, not content:
 * a logo, a palette, a tone-of-voice sample, a forbidden term, a reference
 * shot. They are stored as events in the local audit trail, like every other
 * commerce fact, so there is no table and no migration.
 *
 * The only current consumer is listing submission: before content generation
 * the publishing path folds the brand's banned terms and brand words into the
 * `ContentRequest.constraints` it already sends to loom. See
 * `BrandAssetService.constraintsFor`.
 */
export type BrandAssetType = 'logo' | 'palette' | 'tone' | 'banned_word' | 'reference';

export const BRAND_ASSET_TYPES: readonly BrandAssetType[] = [
  'logo',
  'palette',
  'tone',
  'banned_word',
  'reference',
];

export interface BrandAsset {
  id: string;
  /** Empty means the asset applies to every channel. */
  channel?: string;
  type: BrandAssetType;
  label: string;
  uri: string;
  tags: string[];
  createdAt: string;
}

export interface BrandAssetInput {
  type: BrandAssetType;
  label: string;
  channel?: string;
  uri?: string;
  tags?: string[];
}

const EVENT_ADDED = 'content.brand.asset.added';
const EVENT_REMOVED = 'content.brand.asset.removed';

function assertLabels(input: BrandAssetInput): void {
  if (!BRAND_ASSET_TYPES.includes(input.type)) {
    throw new CommerceError('VALIDATION_FAILED', `unknown brand asset type: ${String(input.type)}`);
  }
  if (typeof input.label !== 'string' || input.label.trim() === '') {
    throw new CommerceError('VALIDATION_FAILED', 'brand asset label is required');
  }
  if (input.channel !== undefined && input.channel.trim() === '') {
    throw new CommerceError('VALIDATION_FAILED', 'brand asset channel must not be blank');
  }
  if (input.tags !== undefined && !Array.isArray(input.tags)) {
    throw new CommerceError('VALIDATION_FAILED', 'brand asset tags must be an array');
  }
}

export class BrandAssetService {
  constructor(private readonly events: EventLog) {}

  /** Add one asset. Returns the projection so callers never guess the id. */
  async add(input: BrandAssetInput): Promise<BrandAsset> {
    assertLabels(input);
    const asset: BrandAsset = {
      id: newId('ba', input.label),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      type: input.type,
      label: input.label.trim(),
      uri: typeof input.uri === 'string' ? input.uri : '',
      tags: (input.tags ?? []).filter((t): t is string => typeof t === 'string'),
      createdAt: new Date().toISOString(),
    };
    await this.events.record({
      eventType: EVENT_ADDED,
      refType: 'brand_asset',
      refId: asset.id,
      payload: assetPayload(asset),
    });
    return asset;
  }

  /** Remove one asset. Unknown ids fail closed instead of silently appending. */
  async remove(id: string): Promise<void> {
    const existing = await new BrandAssetReadModel(this.events).get(id);
    if (!existing) {
      throw new CommerceError('NOT_FOUND', `brand asset not found: ${id}`, false, { assetId: id });
    }
    await this.events.record({
      eventType: EVENT_REMOVED,
      refType: 'brand_asset',
      refId: id,
      payload: { label: existing.label, type: existing.type },
    });
  }

  async list(filter?: { channel?: string; type?: BrandAssetType }): Promise<BrandAsset[]> {
    return new BrandAssetReadModel(this.events).list(filter);
  }

  /**
   * Fold the library into the constraints shape `ContentRequest` already
   * accepts. `banned_word` assets become `banned`; every other asset type
   * contributes its label as a brand word. Assets scoped to another channel
   * are skipped, channel-less assets always apply.
   */
  async constraintsFor(channel: string): Promise<{ banned: string[]; brand: string[] }> {
    const assets = await new BrandAssetReadModel(this.events).list();
    const applicable = assets.filter((a) => a.channel === undefined || a.channel === channel);
    // Sorted by code point: events recorded in the same millisecond share a
    // created_at and are ordered by random id, so without a stable sort the
    // constraint list would differ run to run and make downstream diffs noisy.
    const banned = unique(applicable.filter((a) => a.type === 'banned_word').map((a) => a.label)).sort();
    const brand = unique(applicable.filter((a) => a.type !== 'banned_word').map((a) => a.label)).sort();
    return { banned, brand };
  }
}

/** Read-only projection over the two brand-asset events. */
export class BrandAssetReadModel {
  constructor(private readonly events: EventLog) {}

  async list(filter?: { channel?: string; type?: BrandAssetType }): Promise<BrandAsset[]> {
    const [added, removed] = await Promise.all([
      this.events.list({ eventType: EVENT_ADDED }),
      this.events.list({ eventType: EVENT_REMOVED }),
    ]);
    const removedIds = new Set(removed.map((e) => e.refId ?? '').filter((id) => id !== ''));
    const assets = added
      .map((e) => mapAsset(e))
      .filter((a): a is BrandAsset => a !== undefined)
      .filter((a) => !removedIds.has(a.id));
    return assets.filter(
      (a) =>
        (filter?.channel === undefined || a.channel === undefined || a.channel === filter.channel) &&
        (filter?.type === undefined || a.type === filter.type),
    );
  }

  async get(id: string): Promise<BrandAsset | undefined> {
    const all = await this.list();
    return all.find((a) => a.id === id);
  }
}

function assetPayload(asset: BrandAsset): Record<string, unknown> {
  return {
    id: asset.id,
    type: asset.type,
    label: asset.label,
    uri: asset.uri,
    tags: asset.tags,
    ...(asset.channel !== undefined ? { channel: asset.channel } : {}),
    createdAt: asset.createdAt,
  };
}

function mapAsset(e: CommerceEvent): BrandAsset | undefined {
  const p = e.payload;
  const type = p.type;
  if (typeof type !== 'string' || !BRAND_ASSET_TYPES.includes(type as BrandAssetType)) return undefined;
  if (typeof p.label !== 'string' || p.label === '') return undefined;
  return {
    id: typeof p.id === 'string' && p.id !== '' ? p.id : String(e.refId ?? ''),
    ...(typeof p.channel === 'string' && p.channel !== '' ? { channel: p.channel } : {}),
    type: type as BrandAssetType,
    label: p.label,
    uri: typeof p.uri === 'string' ? p.uri : '',
    tags: Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === 'string') : [],
    createdAt: typeof p.createdAt === 'string' ? p.createdAt : e.createdAt,
  };
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}
