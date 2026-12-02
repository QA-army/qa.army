// Keyset pagination on (createdAt, id). The cursor is opaque to clients, and the same scheme
// maps onto a Postgres index later without changing what clients see.

export const DEFAULT_LIMIT = 50;

export interface PageRequest {
  limit: number;
  cursor?: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

interface Keyed {
  id: string;
  createdAt: string;
}

export class InvalidCursorError extends Error {}

const encode = (item: Keyed) => Buffer.from(JSON.stringify([item.createdAt, item.id])).toString('base64url');

function decode(cursor: string): [string, string] {
  try {
    const key: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(key) && key.length === 2 && key.every((k) => typeof k === 'string')) return key as [string, string];
  } catch {
    // fall through
  }
  throw new InvalidCursorError(`Invalid cursor: ${cursor}`);
}

function compare(a: [string, string], b: [string, string]): number {
  return a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]);
}

export function paginate<T extends Keyed>(items: T[], order: 'asc' | 'desc', page: PageRequest): Page<T> {
  const sign = order === 'asc' ? 1 : -1;
  const key = (item: T): [string, string] => [item.createdAt, item.id];
  let sorted = [...items].sort((a, b) => sign * compare(key(a), key(b)));
  if (page.cursor) {
    const after = decode(page.cursor);
    sorted = sorted.filter((item) => sign * compare(key(item), after) > 0);
  }
  const slice = sorted.slice(0, page.limit);
  const last = slice.at(-1);
  return { items: slice, nextCursor: sorted.length > page.limit && last ? encode(last) : null };
}

/** `limit` arrives as a string the contract has already pattern-checked (1-100). */
export function pageRequest(query: { limit?: string; cursor?: string }): PageRequest {
  return { limit: query.limit ? Number(query.limit) : DEFAULT_LIMIT, cursor: query.cursor || undefined };
}
