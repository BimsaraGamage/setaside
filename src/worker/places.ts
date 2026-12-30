import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { validator } from "hono/validator";
import * as z from "zod";
import { checkPlace, checkPlaceMove, isAlertBelow, isPlaceBalance, PLACES_MAX } from "../money";
import { current } from "./current";
import { place, placeCheck, placeMove } from "./db/schema";
import { json } from "./json";
import { sentAgain } from "./sent-again";
import type { SignedIn } from "./user-check";

const name = z.string().transform((n) => n.trim());

const newPlace = z.object({
  id: z.uuid(),
  name,
  /** Either of the user's currencies (spec 8); none: the spending currency. Fixed once made. */
  currency: z.string().optional(),
  /** `spending` (none given) or `kept`. */
  kind: z.string().optional(),
  /** The balance typed with it, as its first check. */
  balance: z.object({ id: z.uuid(), amountMinor: z.number() }).optional(),
});

const changePlace = z
  .object({
    name,
    kind: z.string(),
    /** "Stop using this place", or use it again. */
    archived: z.boolean(),
    /** Alert below this balance (SAB-102); null: no alert. */
    alertBelowMinor: z.number().nullable(),
  })
  .partial();

const newCheck = z.object({ id: z.uuid(), amountMinor: z.number() });

/** Move money: from one place to another of the same currency. */
const newMove = z.object({
  id: z.uuid(),
  fromPlaceId: z.uuid(),
  toPlaceId: z.uuid(),
  amountMinor: z.number(),
});

/**
 * Every column that names the place an entry moves (SAB-51, SAB-52): the tables of `PLACE_MOVED` in
 * `today-read.ts`, Move money apart. Deleting a place clears them.
 */
const PLACE_COLUMNS: [table: string, column: string][] = [
  ["spend", "place_id"],
  ["commitment_payment", "place_id"],
  ["income", "place_id"],
  ["savings_movement", "place_id"],
  ["person_debt", "place_id"],
  ["plan_extra_payment", "place_id"],
  ["conversion", "from_place_id"],
  ["conversion", "to_place_id"],
];

/** More moves than anyone enters in a cycle. */
const MOVES_MAX = 200;

/** Found by place, so only the new rows are read, however many moves there are by now. */
export const movesSince = (db: SignedIn["Variables"]["db"], userId: string, since: Date) =>
  db
    .select({
      id: placeMove.id,
      fromPlaceId: placeMove.fromPlaceId,
      toPlaceId: placeMove.toPlaceId,
      amountMinor: placeMove.amountMinor,
      createdAt: placeMove.createdAt,
    })
    .from(placeMove)
    .where(
      and(
        inArray(
          placeMove.fromPlaceId,
          db.select({ id: place.id }).from(place).where(eq(place.userId, userId)),
        ),
        gte(placeMove.createdAt, since),
      ),
    )
    .orderBy(desc(placeMove.createdAt))
    .limit(MOVES_MAX);

/** The whole list, in its new order. */
const newOrder = z.object({ ids: z.array(z.uuid()).max(PLACES_MAX) });

/**
 * Places (ticket SAB-50, spec 6 "Where my money is"): add, rename, change kind,
 * reorder, stop using, delete, and Set balance (a new `place_check`; the newest
 * is the balance). Balances, Can spend and the difference are only ever worked
 * out on the phone (`placesView`); Today's one read brings the rows (`today-read.ts`).
 * Move money (ticket SAB-51): a `place_move` between two places of one currency,
 * its Undo, and the list of late (SAB-203). Entries with a place (spends, payments) are saved by their own routes.
 */
export const places = new Hono<SignedIn>()
  .post("/places", json(newPlace), async (c) => {
    const { db, userId, mine } = c.var;
    const b = c.req.valid("json");
    const now = await current(c);
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const row = {
      id: b.id,
      name: b.name,
      currency: b.currency ?? now.settings.spendingCurrency,
      kind: b.kind ?? "spending",
    };
    const problems: string[] = checkPlace(row, now.currencies);
    if (b.balance && !isPlaceBalance(b.balance.amountMinor)) problems.push("balance");
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    const others = await db.query.place.findMany({ where: mine(place), columns: { sortOrder: true } });
    if (others.length >= PLACES_MAX) return c.json({ error: "too_many" as const }, 409);
    const sortOrder = others.reduce((max, p) => Math.max(max, p.sortOrder + 1), 0);
    try {
      const add = db
        .insert(place)
        .values({ ...row, kind: row.kind as "spending" | "kept", sortOrder, userId });
      if (b.balance) {
        await db.batch([
          add,
          db.insert(placeCheck).values({
            id: b.balance.id,
            userId,
            placeId: b.id,
            amountMinor: b.balance.amountMinor,
            checkedAt: new Date(),
          }),
        ]);
      } else await add;
    } catch {
      // An id is already in use.
      return c.json({ error: "conflict" as const }, 409);
    }
    return c.json({ ok: true as const }, 201);
  })
  /** The list's order: every place of the user, once, in the order wanted. */
  .put("/places/order", json(newOrder), async (c) => {
    const { db, mine } = c.var;
    const { ids } = c.req.valid("json");
    const mineNow = await db.query.place.findMany({ where: mine(place), columns: { id: true } });
    const known = new Set(mineNow.map((p) => p.id));
    if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
      return c.json({ error: "invalid" as const }, 400);
    }
    const [first, ...rest] = ids.map((id, i) =>
      db
        .update(place)
        .set({ sortOrder: i })
        .where(and(mine(place), eq(place.id, id))),
    );
    if (first) await db.batch([first, ...rest]);
    return c.json({ ok: true as const });
  })
  .patch("/places/:id", json(changePlace), async (c) => {
    const { db, mine } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    const now = await current(c);
    const old = await db.query.place.findFirst({ where: and(mine(place), eq(place.id, id)) });
    if (!now || !old) return c.json({ error: "not_found" as const }, 404);
    const next = { ...old, ...b };
    const problems: string[] = checkPlace(next, now.currencies);
    if (!isAlertBelow(next.alertBelowMinor)) problems.push("alertBelow");
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    await db
      .update(place)
      .set({
        name: next.name,
        kind: next.kind as "spending" | "kept",
        archived: next.archived,
        alertBelowMinor: next.alertBelowMinor,
      })
      .where(and(mine(place), eq(place.id, id)));
    return c.json({ ok: true as const });
  })
  /**
   * Delete: a place with no balance typed goes at once; one with balances only
   * with `?balances=delete` (the phone asks first), and they go with it.
   */
  .delete(
    "/places/:id",
    validator("query", (q) => ({ balances: q.balances })),
    async (c) => {
      const { db, mine, userId } = c.var;
      const id = c.req.param("id");
      const old = await db.query.place.findFirst({
        where: and(mine(place), eq(place.id, id)),
        columns: { id: true },
      });
      if (!old) return c.json({ error: "not_found" as const }, 404);
      const checks = and(mine(placeCheck), eq(placeCheck.placeId, id));
      const has = await db.select({ id: placeCheck.id }).from(placeCheck).where(checks).limit(1);
      if (has.length && c.req.valid("query").balances !== "delete") {
        return c.json({ error: "has_balances" as const }, 409);
      }
      // Its balances and its Move money rows go with it; the entries that moved it stay, with no place.
      // `updated_at` is left as it is: an entry was not changed, so Undo salary day stays (spec 2).
      // Fixed SQL, every statement scoped to the signed-in user (`?1`); `?2` is the place.
      const d1 = db.$client;
      const run = (statement: string) => d1.prepare(statement).bind(userId, id);
      await d1.batch([
        run("delete from place_check where user_id = ?1 and place_id = ?2"),
        ...PLACE_COLUMNS.map(([table, column]) =>
          run(`update "${table}" set ${column} = null where user_id = ?1 and ${column} = ?2`),
        ),
        run("delete from place_move where user_id = ?1 and (from_place_id = ?2 or to_place_id = ?2)"),
        run("delete from place where user_id = ?1 and id = ?2"),
      ]);
      return c.json({ ok: true as const });
    },
  )
  /** Move money (spec 6): out of one place, into another of the same currency. Free money stays the same. */
  .post("/places/moves", json(newMove), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const mineNow = await db.query.place.findMany({
      where: mine(place),
      columns: { id: true, currency: true, archived: true },
    });
    const problems = checkPlaceMove(b, mineNow);
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    try {
      await db.insert(placeMove).values({ ...b, userId });
    } catch {
      // The id is already in use.
      return sentAgain(
        c,
        db.query.placeMove.findFirst({ where: and(mine(placeMove), eq(placeMove.id, b.id)) }),
        (m) =>
          m.fromPlaceId === b.fromPlaceId && m.toPlaceId === b.toPlaceId && m.amountMinor === b.amountMinor,
      );
    }
    return c.json({ ok: true as const }, 201);
  })
  /**
   * The moves entered since a day (SAB-203), newest first: Tell it asks for them to say a move is in already.
   * Not part of Today's read, which every opening of the app pays for.
   */
  .get("/places/moves", async (c) => {
    const { db, userId } = c.var;
    const day = z.iso.date().safeParse(c.req.query("since"));
    if (!day.success) return c.json({ error: "invalid" as const, problems: ["since" as const] }, 400);
    // No time zone's day starts more than 14 hours before the UTC one.
    const since = new Date(Date.parse(day.data) - 14 * 3_600_000);
    const moves = await movesSince(db, userId, since);
    return c.json({ moves: moves.map((m) => ({ ...m, createdAt: m.createdAt.getTime() })) });
  })
  /** Undo of Move money: both balances are as before it. */
  .delete("/places/moves/:id", async (c) => {
    const { db, mine } = c.var;
    const row = and(mine(placeMove), eq(placeMove.id, c.req.param("id")));
    const old = await db.select({ id: placeMove.id }).from(placeMove).where(row).limit(1);
    if (!old.length) return c.json({ error: "not_found" as const }, 404);
    await db.delete(placeMove).where(row);
    return c.json({ ok: true as const });
  })
  /** Set balance: what the place holds now, as typed. */
  .post("/places/:id/checks", json(newCheck), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    const old = await db.query.place.findFirst({
      where: and(mine(place), eq(place.id, id)),
      columns: { id: true },
    });
    if (!old) return c.json({ error: "not_found" as const }, 404);
    if (!isPlaceBalance(b.amountMinor)) {
      return c.json({ error: "invalid" as const, problems: ["balance" as const] }, 400);
    }
    try {
      await db
        .insert(placeCheck)
        .values({ id: b.id, userId, placeId: id, amountMinor: b.amountMinor, checkedAt: new Date() });
    } catch {
      // The id is already in use.
      return c.json({ error: "conflict" as const }, 409);
    }
    return c.json({ ok: true as const }, 201);
  })
  /** Undo of Set balance: the balance typed before it counts again. */
  .delete("/places/:id/checks/:checkId", async (c) => {
    const { db, mine } = c.var;
    const row = and(
      mine(placeCheck),
      eq(placeCheck.placeId, c.req.param("id")),
      eq(placeCheck.id, c.req.param("checkId")),
    );
    const old = await db.select({ id: placeCheck.id }).from(placeCheck).where(row).limit(1);
    if (!old.length) return c.json({ error: "not_found" as const }, 404);
    await db.delete(placeCheck).where(row);
    return c.json({ ok: true as const });
  });
