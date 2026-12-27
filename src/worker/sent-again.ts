import type { Context } from "hono";

/**
 * The answer after an insert failed. The same entry sent again (its first answer was lost, or a Tell it card saved
 * twice, SAB-189) is there already and is answered as saved. Only the row itself says so: an id used for something
 * else, or any other failure, stays a 409 and nothing counts as saved.
 */
export async function sentAgain<T extends { amountMinor: number }>(
  c: Context,
  /** The user's own row with that id. */
  row: PromiseLike<T | undefined>,
  same: (row: T) => boolean,
) {
  const had = await row;
  return had && same(had)
    ? c.json({ ok: true as const, already: true as const }, 200)
    : c.json({ error: "conflict" as const }, 409);
}
