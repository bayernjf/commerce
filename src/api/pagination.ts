import type { Context } from 'hono';
import { GrowthError } from '../research/errors.js';
import type { PageQuery } from '../util/page.js';

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

export type { PageQuery } from '../util/page.js';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PAGE_LIMIT;
  if (!/^\d+$/.test(raw)) {
    throw new GrowthError('VALIDATION_FAILED', 'limit must be a positive integer', 400);
  }
  const limit = Number(raw);
  if (limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new GrowthError(
      'VALIDATION_FAILED',
      `limit must be between 1 and ${MAX_PAGE_LIMIT}`,
      400,
    );
  }
  return limit;
}

function decodeCursor(raw: string | undefined): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      offset?: unknown;
    };
    if (!Number.isInteger(parsed.offset) || (parsed.offset as number) < 0) throw new Error('bad');
    return parsed.offset as number;
  } catch {
    throw new GrowthError('VALIDATION_FAILED', 'cursor is invalid; pass the nextCursor value', 400);
  }
}

export function parsePageQuery(c: Context): PageQuery {
  return { limit: parseLimit(c.req.query('limit')), offset: decodeCursor(c.req.query('cursor')) };
}

/** Slice an already ordered list; cursor encodes the next offset. */
export function paginate<T>(items: readonly T[], query: PageQuery): Page<T> {
  const page = items.slice(query.offset, query.offset + query.limit);
  const nextOffset = query.offset + page.length;
  const nextCursor =
    nextOffset < items.length
      ? Buffer.from(JSON.stringify({ offset: nextOffset })).toString('base64url')
      : null;
  return { items: [...page], nextCursor };
}

export function sendPage<T>(c: Context, items: readonly T[]): Response {
  return c.json(paginate(items, parsePageQuery(c)));
}

/**
 * Repository-backed pagination: the fetcher receives limit+1 so the extra row
 * proves a next page exists without a second COUNT query.
 */
export async function sendPageFromQuery<T>(
  c: Context,
  fetchPage: (query: PageQuery) => Promise<T[]>,
): Promise<Response> {
  const query = parsePageQuery(c);
  const rows = await fetchPage({ limit: query.limit + 1, offset: query.offset });
  const items = rows.slice(0, query.limit);
  const nextOffset = query.offset + items.length;
  return c.json({
    items,
    nextCursor:
      rows.length > query.limit
        ? Buffer.from(JSON.stringify({ offset: nextOffset })).toString('base64url')
        : null,
  });
}
