import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod";
import { type BankLeft, checkSpend, isBankLeft, moveIntoCycle } from "../money";
import { spend } from "./db/schema";
import { json } from "./json";
import { bool } from "./today-read";
import type { SignedIn } from "./user-check";
import { readForWrite } from "./write-read";

const note = z
  .string()
  .nullish()
  .transform((n) => n?.trim() || null);

/** The pot it comes from (item 7); null means free money. */
const potId = z.uuid().nullish();

/** The card it was paid with (item 18); null means cash. */
const cardId = z.uuid().nullish();

/** The place the money came out of (SAB-51); null moves no place. */
const placeId = z.uuid().nullish();

/** Time of day, "HH:MM" in the home time zone (SAB-109); `checkSpend` checks its shape. */
const spentAt = z.string().nullish();

/** What the bank's message said was left on the card (SAB-212). A wrong one is dropped, never the spend. */
const bankLeft = {
  bankLeftMinor: z.number().nullish().catch(null),
  bankLeftAt: z.string().nullish().catch(null),
};
const NO_BANK_LEFT = { bankLeftMinor: null, bankLeftAt: null };
/** The bank figure to keep with a spend: only a fit one, only on a card. */
function bankLeftOf(b: BankLeft, cardId: string | null) {
  const { bankLeftMinor = null, bankLeftAt = null } = b;
  return cardId && isBankLeft(bankLeftMinor, bankLeftAt) ? { bankLeftMinor, bankLeftAt } : NO_BANK_LEFT;
}

const newSpend = z.object({
  id: z.uuid(),
  spentOn: z.string(),
  spentAt,
  amountMinor: z.number().int(),
  note,
  potId,
  cardId,
  placeId,
  /** Left out of the spending speed (item 8). */
  oneOff: z.boolean().optional(),
  /** A spend to finish (SAB-76): saved quickly, finished later. */
  toFinish: z.boolean().optional(),
  /** Sent from the phone's unsent queue (item 24): a spend from an ended cycle moves into this one. */
  queued: z.boolean().optional(),
  ...bankLeft,
});

const changeSpend = z
  .object({
    spentOn: z.string(),
    spentAt,
    amountMinor: z.number().int(),
    note,
    potId,
    cardId,
    placeId,
    oneOff: z.boolean(),
    toFinish: z.boolean(),
    ...bankLeft,
  })
  .partial();

/** A pot, card or place as `checkSpend` needs it (0/1 `archived` as stored). */
interface Holder {
  id: string;
  currency: string;
  archived: number;
}

/**
 * The signed-in user's pot, card or place `?2` and, on a change, the one spend `?3` has now
 * (null ids match none).
 */
const HOLDERS = (table: "pot" | "card" | "place", also = "?3") =>
  `select id, currency, archived from ${table} where user_id = ?1 and id in (?2, ${also})`;
const HOLDERS_OF_SPEND = (table: "pot" | "card" | "place") =>
  HOLDERS(table, `(select ${table}_id from spend where user_id = ?1 and id = ?3)`);

/** The signed-in user's spend with this id. */
const SPEND = `select id, cycle_id as cycleId, spent_on as spentOn, spent_at as spentAt, amount_minor as amountMinor,
    currency, note, pot_id as potId, card_id as cardId, one_off as oneOff, place_id as placeId, to_finish as toFinish,
    bank_left_minor as bankLeftMinor, bank_left_at as bankLeftAt
  from spend where user_id = ?1 and id = ?2`;

interface SpendRow {
  id: string;
  cycleId: string;
  spentOn: string;
  spentAt: string | null;
  amountMinor: number;
  currency: string;
  note: string | null;
  potId: string | null;
  cardId: string | null;
  oneOff: number;
  placeId: string | null;
  toFinish: number;
  bankLeftMinor: number | null;
  bankLeftAt: string | null;
}

/** The holder with this id, as the one-item list `checkSpend` takes; none when there is no such one. */
function only(rows: Holder[], id: string | null | undefined) {
  const found = id ? rows.find((r) => r.id === id) : undefined;
  return found ? [{ id: found.id, currency: found.currency, archived: bool(found.archived) }] : [];
}

/**
 * Spends (backlog items 4, 7 and 8, spec 4, 7 and 10): add, change and delete, in
 * the current cycle only (ended cycles are locked), from free money or a pot in
 * use, marked one-off or not, out of a place or none (SAB-51; a card spend never
 * has one), to finish later or not (SAB-76). The phone works out every number.
 */
export const addSpend = new Hono<SignedIn>().post("/spends", json(newSpend), async (c) => {
  const { db, userId } = c.var;
  const { queued, ...b } = c.req.valid("json");
  // One D1 batch for every read (SAB-45).
  const { now, saved, pots, cards, places } = await readForWrite<{
    saved: SpendRow[];
    pots: Holder[];
    cards: Holder[];
    places: Holder[];
  }>(c, {
    saved: [SPEND, b.id],
    pots: [HOLDERS("pot"), b.potId ?? null, null],
    cards: [HOLDERS("card"), b.cardId ?? null, null],
    places: [HOLDERS("place"), b.placeId ?? null, null],
  });
  // Saved once (item 24, spec 11): a resend of this user's spend is answered as saved, whatever its cycle now.
  if (saved[0]) return c.json({ ok: true as const, cycleId: saved[0].cycleId, already: true as const }, 200);
  if (!now) return c.json({ error: "not_set_up" as const }, 404);
  const inPot = only(pots, b.potId);
  const moved = queued
    ? moveIntoCycle(b.spentOn, now.cycle.startedOn)
    : { spentOn: b.spentOn, movedFrom: null };
  const row = {
    ...b,
    spentOn: moved.spentOn,
    spentAt: b.spentAt ?? null,
    potId: b.potId ?? null,
    cardId: b.cardId ?? null,
    // A card spend moves no place until the card bill is paid (spec 6).
    placeId: b.cardId ? null : (b.placeId ?? null),
    oneOff: b.oneOff ?? false,
    toFinish: b.toFinish ?? false,
    ...bankLeftOf(b, b.cardId ?? null),
    // A spend is in its pot's currency (a salary-currency pot's, spec 8), else the spending currency.
    currency: inPot[0]?.currency ?? now.settings.spendingCurrency,
  };
  const problems = checkSpend(row, {
    today: now.today,
    cycleStartedOn: now.cycle.startedOn,
    ...now.currencies,
    pots: inPot,
    cards: only(cards, row.cardId),
    places: only(places, row.placeId),
  });
  if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
  try {
    await db.insert(spend).values({ ...row, userId, cycleId: now.cycle.id });
  } catch {
    // The id is already in use.
    return c.json({ error: "conflict" as const }, 409);
  }
  return c.json(
    {
      ok: true as const,
      cycleId: now.cycle.id,
      ...(moved.movedFrom ? { movedFrom: moved.movedFrom } : {}),
    },
    201,
  );
});

/**
 * Change and delete a spend. Adding one is `addSpend`, kept on its own so the agent
 * part of the API (ADR 0005) saves a spend through the very same route and checks.
 */
export const spends = new Hono<SignedIn>()
  .route("/", addSpend)
  .patch("/spends/:id", json(changeSpend), async (c) => {
    const { db, mine } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    // One D1 batch for every read (SAB-45): the pot and card it moves to and the ones it has now.
    const { now, found, pots, cards, places } = await readForWrite<{
      found: SpendRow[];
      pots: Holder[];
      cards: Holder[];
      places: Holder[];
    }>(c, {
      found: [SPEND, id],
      pots: [HOLDERS_OF_SPEND("pot"), b.potId ?? null, id],
      cards: [HOLDERS_OF_SPEND("card"), b.cardId ?? null, id],
      places: [HOLDERS_OF_SPEND("place"), b.placeId ?? null, id],
    });
    const row = found[0];
    if (!now || !row) return c.json({ error: "not_found" as const }, 404);
    if (row.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    const old = { ...row, oneOff: bool(row.oneOff), toFinish: bool(row.toFinish) };
    const nextPotId = b.potId === undefined ? old.potId : b.potId;
    const inPot = only(pots, nextPotId);
    const nextCardId = b.cardId === undefined ? old.cardId : b.cardId;
    // Put on a card, it leaves its place (spec 6).
    const nextPlaceId = nextCardId ? null : b.placeId === undefined ? old.placeId : b.placeId;
    // The figure is of the card its message was about: another card has none, unless it is sent along (an Undo).
    const keptLeft = nextCardId === old.cardId ? old : NO_BANK_LEFT;
    const next = {
      ...old,
      ...b,
      ...bankLeftOf(b.bankLeftAt === undefined ? keptLeft : b, nextCardId),
      potId: nextPotId,
      cardId: nextCardId,
      placeId: nextPlaceId,
      currency: inPot[0]?.currency ?? now.settings.spendingCurrency,
    };
    const problems = checkSpend(next, {
      today: now.today,
      cycleStartedOn: now.cycle.startedOn,
      ...now.currencies,
      pots: inPot,
      keepPotId: old.potId,
      cards: only(cards, nextCardId),
      keepCardId: old.cardId,
      places: only(places, nextPlaceId),
      keepPlaceId: old.placeId,
    });
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    await db
      .update(spend)
      .set({
        spentOn: next.spentOn,
        spentAt: next.spentAt,
        amountMinor: next.amountMinor,
        currency: next.currency,
        note: next.note,
        potId: next.potId,
        cardId: next.cardId,
        placeId: next.placeId,
        oneOff: next.oneOff,
        toFinish: next.toFinish,
        bankLeftMinor: next.bankLeftMinor,
        bankLeftAt: next.bankLeftAt,
      })
      .where(and(mine(spend), eq(spend.id, id)));
    return c.json({ ok: true as const });
  })
  .delete("/spends/:id", async (c) => {
    const { db, mine } = c.var;
    const id = c.req.param("id");
    const { now, found } = await readForWrite<{ found: SpendRow[] }>(c, { found: [SPEND, id] });
    const old = found[0];
    if (!now || !old) return c.json({ error: "not_found" as const }, 404);
    if (old.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    await db.delete(spend).where(and(mine(spend), eq(spend.id, id)));
    return c.json({ ok: true as const });
  });
