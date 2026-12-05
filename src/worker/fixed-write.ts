import type { SignedIn } from "./user-check";

/**
 * Writes as fixed SQL in ONE D1 batch (ticket SAB-98), the write side of
 * `readForWrite`: building each insert and update with Drizzle cost CPU per
 * row, and salary day writes up to ~30 rows (26 ms live on the free plan's 10).
 *
 * Same rules as `write-read.ts`: `?1` is the signed-in user (`c.var.userId`);
 * every row written carries `user_id = ?1` and every update or delete is scoped
 * to it (`where user_id = ?1 and …`), like `mine()`; a statement's own values
 * are `?2`, `?3`… in order. Columns left out get their SQL default.
 */
export type Write = readonly [sql: string, ...values: (string | number | null)[]];

/** Runs the writes in order, all or none (D1 batches are one transaction). */
export async function writeBatch(
  c: { var: Pick<SignedIn["Variables"], "db" | "userId"> },
  writes: readonly Write[],
): Promise<void> {
  if (!writes.length) return;
  const d1 = c.var.db.$client;
  await d1.batch(writes.map(([sql, ...values]) => d1.prepare(sql).bind(c.var.userId, ...values)));
}
