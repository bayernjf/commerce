/** Shared keyset/offset page input for repository and service list methods. */
export interface PageQuery {
  limit: number;
  offset: number;
}

/**
 * Append `LIMIT ? OFFSET ?` to a SELECT. Callers that need to know whether a
 * next page exists ask for `limit + 1` rows and trim in the HTTP layer.
 */
export function pageClause(page?: PageQuery): { sql: string; params: number[] } {
  if (page === undefined) return { sql: '', params: [] };
  return { sql: ' LIMIT ? OFFSET ?', params: [page.limit, page.offset] };
}
