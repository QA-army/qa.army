// What one board snapshot does to the rows already stored (Store.putSnapshotRows), decided here once so the three stores
// cannot disagree. Pure: it reads the board's stored rows and the snapshot, and says which rows to write.
//
// - Every posted row carries the snapshot's own `at` (the route sets it; a row that does not is a bug and throws).
// - A posted row is written when its `at` is newer than its key's stored row: equal or older is ignored, so a resend writes
//   nothing and a snapshot that arrives late (an older `at` after a newer one) cannot overwrite a newer row.
// - A posted key with no stored row is written unless some stored row of the board is newer than it: a newer snapshot of the
//   whole board (a snapshot is the whole board) did not have that key, so an older one must not bring it back.
// - A stored row that is not in the snapshot, is not gone yet and is older than the snapshot's `at` is stored again, a new
//   version of the row, with `gone` true and the snapshot's `at`. Giving it that `at` is what keeps an older snapshot, one
//   still newer than the row's own, from bringing it back. Rows are never deleted.
import type { BoardSnapshotResult, TicketSnapshotRow } from '@qa-army-platform/contracts';

export interface SnapshotPlan extends BoardSnapshotResult {
  /** Every row to store, upserted by key: the posted rows that won, then the rows marked gone. */
  writes: TicketSnapshotRow[];
}

/** `stored` is every row of the board the team has, gone or not; `rows` is the snapshot's, all of `board`. */
export function planSnapshot(board: string, at: string, stored: readonly TicketSnapshotRow[], rows: readonly TicketSnapshotRow[]): SnapshotPlan {
  const wrong = rows.find((row) => row.board !== board);
  if (wrong) throw new Error(`a snapshot of board ${board} has a row of board ${wrong.board}`);
  const other = rows.find((row) => row.at !== at);
  if (other) throw new Error(`a snapshot at ${at} has a row at ${other.at}: every row is from the snapshot's own time`);
  if (new Set(rows.map((row) => row.key)).size !== rows.length) throw new Error(`a snapshot of board ${board} has a key twice`);
  const have = new Map(stored.map((row) => [row.key, row]));
  const newest = stored.reduce((latest, row) => (row.at > latest ? row.at : latest), '');
  const posted = new Set<string>();
  const writes: TicketSnapshotRow[] = [];
  let ignoredOlder = 0;
  for (const row of rows) {
    posted.add(row.key);
    const was = have.get(row.key);
    if (was ? row.at > was.at : row.at >= newest) writes.push(row);
    else ignoredOlder += 1;
  }
  const written = writes.length;
  for (const row of stored) {
    if (!posted.has(row.key) && !row.gone && row.at < at) writes.push({ ...row, gone: true, at });
  }
  return { writes, written, ignoredOlder, markedGone: writes.length - written };
}

/** Rows in byte order of their key, the order every store lists them in. */
export const byKey = (a: { key: string }, b: { key: string }): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
