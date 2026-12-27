import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod";
import {
  checkGotBack,
  checkGotBackChange,
  checkIncomeDay,
  checkPayback,
  checkPersonChange,
  checkPersonDebt,
  inThisCycle,
  keepRoomMinor,
  PERSON_NAME_MAX,
  type PersonDebtEntry,
  paybackName,
  stillToPayMinor,
} from "../money";
import { current } from "./current";
import { commitment, commitmentPayment, income, personDebt } from "./db/schema";
import { goneBody, lowerGoals } from "./from-goal";
import { goalsKept } from "./goals-kept";
import { json } from "./json";
import { placeId, placesUsable } from "./place-use";
import { sentAgain } from "./sent-again";
import type { SignedIn } from "./user-check";

/** One Got it back on money lent (item 20): a `paid_back` income. */
export interface GotBackLine {
  id: string;
  cycleId: string;
  amountMinor: number;
  toSavingsMinor: number;
  on: string;
  /** Kept for a payback (SAB-100): how much, and which. */
  keptMinor: number;
  keptForId: string | null;
}

/** One person entry for People, its page, Add income and the free money of its cycle (spec 9). */
export interface PersonDebtLine extends PersonDebtEntry {
  cycleId: string;
  /** Lent: each Got it back, oldest first. Borrowed: none (its paybacks are commitments). */
  gotBack: GotBackLine[];
  /** Borrowed: the money it came in as (its `borrowed` income); null for lent. */
  incomeId: string | null;
  /** Made by Split a bill: the split's id (SAB-100 shows "part of <split>"). */
  splitId: string | null;
  /** Lent: the place it came out of. Borrowed: the place its income landed in. Null: none (SAB-122). */
  placeId: string | null;
  /** Borrowed: the part of its income sent to savings; lent: 0 (SAB-122). */
  toSavingsMinor: number;
}

/**
 * Every person entry of the user, oldest first (spec 9), with what is back so
 * far, all cycles: lent, the `paid_back` incomes; borrowed, what payments on
 * its paybacks cover (another currency counts what it covers).
 */
export async function personDebtLines(c: { var: SignedIn["Variables"] }): Promise<PersonDebtLine[]> {
  const { db, mine } = c.var;
  const debts = await db.query.personDebt.findMany({
    where: mine(personDebt),
    orderBy: [personDebt.madeOn, personDebt.createdAt, personDebt.id],
  });
  if (debts.length === 0) return [];
  const incomes = await db.query.income.findMany({
    where: and(mine(income), isNotNull(income.personDebtId)),
    columns: {
      id: true,
      kind: true,
      cycleId: true,
      amountMinor: true,
      toSavingsMinor: true,
      receivedOn: true,
      personDebtId: true,
      keptForId: true,
      keptMinor: true,
      placeId: true,
    },
    orderBy: [income.receivedOn, income.createdAt],
  });
  const paid = await db
    .select({
      personDebtId: commitment.personDebtId,
      covered: sql<number>`sum(case when ${commitmentPayment.currency} = ${commitment.currency} then ${commitmentPayment.amountMinor} else coalesce(${commitmentPayment.coversMinor}, 0) end)`,
    })
    .from(commitmentPayment)
    .innerJoin(commitment, eq(commitment.id, commitmentPayment.commitmentId))
    .where(and(mine(commitmentPayment), mine(commitment), eq(commitment.kind, "person_payback")))
    .groupBy(commitment.personDebtId);
  return personDebtLinesOf({ debts, incomes, paid });
}

/** The rows `personDebtLines` reads (Today reads the same in its one batch, `today-read.ts`). */
export interface PersonDebtRows {
  debts: Omit<typeof personDebt.$inferSelect, "userId" | "createdAt" | "updatedAt">[];
  /** Incomes linked to a person entry, oldest first. */
  incomes: {
    id: string;
    kind: (typeof income.$inferSelect)["kind"];
    cycleId: string;
    amountMinor: number;
    toSavingsMinor: number;
    receivedOn: string;
    personDebtId: string | null;
    keptForId: string | null;
    keptMinor: number;
    placeId: string | null;
  }[];
  /** What payments on each borrowed entry's paybacks cover. */
  paid: { personDebtId: string | null; covered: number }[];
}

/** Person entry lines from their rows. */
export function personDebtLinesOf({ debts, incomes, paid }: PersonDebtRows): PersonDebtLine[] {
  return debts.map((d) => {
    const own = incomes.filter((i) => i.personDebtId === d.id);
    const gotBack = own
      .filter((i) => i.kind === "paid_back")
      .map((i) => ({
        id: i.id,
        cycleId: i.cycleId,
        amountMinor: i.amountMinor,
        toSavingsMinor: i.toSavingsMinor,
        on: i.receivedOn,
        keptMinor: i.keptMinor,
        keptForId: i.keptForId,
      }));
    const backMinor =
      d.direction === "lent"
        ? gotBack.reduce((t, g) => t + g.amountMinor, 0)
        : Number(paid.find((r) => r.personDebtId === d.id)?.covered ?? 0);
    const borrowedIncome = own.find((i) => i.kind === "borrowed");
    return {
      id: d.id,
      cycleId: d.cycleId,
      personName: d.personName,
      direction: d.direction,
      currency: d.currency,
      amountMinor: d.amountMinor,
      madeOn: d.madeOn,
      settledOn: d.settledOn,
      backBy: d.backBy ?? null,
      backMinor,
      gotBack,
      incomeId: borrowedIncome?.id ?? null,
      splitId: d.splitId ?? null,
      placeId: (d.direction === "lent" ? d.placeId : borrowedIncome?.placeId) ?? null,
      toSavingsMinor: borrowedIncome?.toSavingsMinor ?? 0,
    };
  });
}

const name = z.string().transform((n) => n.trim());

const newDebt = z.object({
  id: z.uuid(),
  direction: z.enum(["lent", "borrowed"]),
  personName: name,
  /** Either of the user's currencies (spec 8); none: the spending currency. */
  currency: z.string().optional(),
  amountMinor: z.number().int(),
  /** Borrowed: the income it comes in as, and the part of it sent to savings. */
  incomeId: z.uuid().optional(),
  toSavingsMinor: z.number().int().default(0),
  /** Borrowed: the payback commitment, when a date is given. */
  payback: z.object({ id: z.uuid(), plannedMinor: z.number().int(), dueOn: z.string() }).nullish(),
  /** Lent: the place the money came out of. Borrowed: the place it landed in (SAB-52). Null moves no place. */
  placeId,
  /** Lent: when it should be back (SAB-91); null or none for no date. */
  backBy: z.string().nullish(),
});

const newBack = z.object({
  id: z.uuid(),
  amountMinor: z.number().int(),
  toSavingsMinor: z.number().int(),
  /** The place the money landed in (SAB-52); null moves no place. */
  placeId,
  /** Its own day when an Undo of a delete puts it back (SAB-90); none: today. */
  receivedOn: z.string().optional(),
  /** Some kept for a payback that is coming up (SAB-100); none keeps nothing. */
  keep: z.object({ commitmentId: z.uuid(), minor: z.number().int() }).nullish(),
});

/** A fix to one Got it back (SAB-122): its day and the part kept for a payback stay. */
const changeBack = z.object({
  amountMinor: z.number().int(),
  toSavingsMinor: z.number().int(),
  placeId,
  lower: lowerGoals,
});

const newPayback = z.object({ id: z.uuid(), plannedMinor: z.number().int(), dueOn: z.string() });

const settle = z.object({ settled: z.boolean() });

/** A fix to an entry in place (SAB-122): direction and currency stay. */
const changeDebt = z.object({
  personName: name,
  amountMinor: z.number().int(),
  madeOn: z.string(),
  /** Lent: the place it came out of. Borrowed: the place it landed in. Null moves no place. */
  placeId,
  /** Lent: when it should be back; null for no date. */
  backBy: z.string().nullish(),
});

/** New names for entries that are one person (SAB-149): only the name moves, never money. */
const newNames = z.object({
  names: z
    .array(z.object({ id: z.uuid(), personName: z.string().trim().min(1).max(PERSON_NAME_MAX) }))
    .min(1)
    .max(500),
});

/**
 * People (backlog item 20, spec 9): I lent money (out of free money now) and I
 * borrowed (in like extra income, with a payback commitment); Got it back on
 * money lent (split like extra income); paybacks added on money borrowed;
 * Settled closes an entry. Undo of each is a delete or the opposite change.
 */
export const addPersonDebt = new Hono<SignedIn>().post("/people", json(newDebt), async (c) => {
  const { db, mine, userId } = c.var;
  const b = c.req.valid("json");
  const now = await current(c);
  if (!now) return c.json({ error: "not_set_up" as const }, 404);
  const currency = b.currency ?? now.settings.spendingCurrency;
  const problems: string[] = checkPersonDebt(
    { ...b, currency },
    { ...now.currencies, cycleStartedOn: now.cycle.startedOn },
  );
  if (b.direction === "borrowed" && !b.incomeId) problems.push("new_id");
  if (!(await placesUsable(c, [{ placeId: b.placeId, currency }]))) problems.push("place");
  if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
  try {
    await db.batch([
      db.insert(personDebt).values({
        id: b.id,
        userId,
        cycleId: now.cycle.id,
        personName: b.personName,
        direction: b.direction,
        currency,
        amountMinor: b.amountMinor,
        madeOn: now.today,
        // Money lent leaves its place here; money borrowed lands with its income.
        placeId: b.direction === "lent" ? (b.placeId ?? null) : null,
        backBy: b.backBy ?? null,
      }),
      ...(b.direction === "borrowed" && b.incomeId
        ? [
            db.insert(income).values({
              id: b.incomeId,
              userId,
              cycleId: now.cycle.id,
              kind: "borrowed",
              currency,
              amountMinor: b.amountMinor,
              toSavingsMinor: b.toSavingsMinor,
              receivedOn: now.today,
              personDebtId: b.id,
              placeId: b.placeId ?? null,
            }),
          ]
        : []),
      ...(b.direction === "borrowed" && b.payback
        ? [
            db.insert(commitment).values({
              id: b.payback.id,
              userId,
              cycleId: now.cycle.id,
              name: paybackName(b.personName),
              kind: "person_payback",
              currency,
              plannedMinor: b.payback.plannedMinor,
              dueOn: b.payback.dueOn,
              personDebtId: b.id,
            }),
          ]
        : []),
    ]);
  } catch {
    // An id is already in use.
    return sentAgain(
      c,
      db.query.personDebt.findFirst({ where: and(mine(personDebt), eq(personDebt.id, b.id)) }),
      (p) => p.direction === b.direction && p.currency === currency && p.amountMinor === b.amountMinor,
    );
  }
  return c.json({ ok: true as const }, 201);
});

/**
 * The rest of People. Adding an entry is `addPersonDebt`, kept on its own so the agent
 * part of the API (ADR 0005) records money lent through the very same route and checks.
 */
export const people = new Hono<SignedIn>()
  .route("/", addPersonDebt)
  .delete("/people/:id", json(goneBody), async (c) => {
    const { db, mine } = c.var;
    const id = c.req.param("id");
    const now = await current(c);
    const d = (await personDebtLines(c)).find((x) => x.id === id);
    if (!now || !d) return c.json({ error: "not_found" as const }, 404);
    // Ended cycles are locked: an entry made there stays (Settled closes it).
    if (d.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    if (d.backMinor > 0 || d.gotBack.length > 0) return c.json({ error: "paid" as const }, 409);
    const paybacks = await db.query.commitment.findMany({
      where: and(mine(commitment), eq(commitment.personDebtId, id)),
      columns: { cycleId: true },
    });
    if (paybacks.some((k) => k.cycleId !== now.cycle.id)) return c.json({ error: "locked" as const }, 409);
    // Borrowed money put in savings goes with it (SAB-135).
    const change = { currency: d.currency, amountMinor: -d.toSavingsMinor };
    const kept = await goalsKept(c, [change], c.req.valid("json").lower);
    if (kept.refused) return c.json(kept.refused, 409);
    await db.batch([
      db.delete(commitment).where(and(mine(commitment), eq(commitment.personDebtId, id))),
      db.delete(income).where(and(mine(income), eq(income.personDebtId, id))),
      db.delete(personDebt).where(and(mine(personDebt), eq(personDebt.id, id))),
      ...kept.writes,
    ]);
    return c.json({ ok: true as const, lowered: kept.lowered });
  })
  // The same person under two names (SAB-149). A name moves no money, so entries of
  // ended cycles and of splits take it too; an ended cycle's paybacks keep theirs.
  // Undo sends the old names back.
  .put("/people/names", json(newNames), async (c) => {
    const { db, mine } = c.var;
    const { names } = c.req.valid("json");
    const now = await current(c);
    const debts = await db.query.personDebt.findMany({
      where: mine(personDebt),
      columns: { id: true, personName: true, direction: true },
    });
    const changes = names.map((n) => ({ ...n, old: debts.find((d) => d.id === n.id) }));
    if (!now || changes.some((x) => !x.old)) return c.json({ error: "not_found" as const }, 404);
    const at = new Date();
    const [first, ...rest] = changes.flatMap(({ id, personName, old }) => [
      db
        .update(personDebt)
        .set({ personName, updatedAt: at })
        .where(and(mine(personDebt), eq(personDebt.id, id))),
      ...(old?.direction === "borrowed"
        ? [
            db
              .update(commitment)
              .set({ name: paybackName(personName) })
              .where(
                and(
                  mine(commitment),
                  eq(commitment.personDebtId, id),
                  eq(commitment.cycleId, now.cycle.id),
                  eq(commitment.name, paybackName(old.personName)),
                ),
              ),
          ]
        : []),
    ]);
    if (first) await db.batch([first, ...rest]);
    return c.json({ ok: true as const });
  })
  .put("/people/:id", json(changeDebt), async (c) => {
    const { db, mine } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    const now = await current(c);
    const d = (await personDebtLines(c)).find((x) => x.id === id);
    if (!now || !d) return c.json({ error: "not_found" as const }, 404);
    // Ended cycles are locked, as for every other record.
    if (d.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    // A split's entries go with the split's total and payers: Undo the split instead.
    if (d.splitId) return c.json({ error: "split" as const }, 409);
    const paybacks =
      d.direction === "borrowed"
        ? await db.query.commitment.findMany({
            where: and(mine(commitment), eq(commitment.personDebtId, id)),
          })
        : [];
    const open = paybacks.filter((k) => k.state === "open" && k.cycleId === now.cycle.id);
    const payments = open.length
      ? await db.query.commitmentPayment.findMany({
          where: and(
            mine(commitmentPayment),
            inArray(
              commitmentPayment.commitmentId,
              open.map((k) => k.id),
            ),
          ),
        })
      : [];
    const setAsideMinor = open.reduce(
      (t, k) => t + stillToPayMinor({ ...k, payments: payments.filter((p) => p.commitmentId === k.id) }),
      0,
    );
    const backBy = b.backBy ?? null;
    const problems: string[] = checkPersonChange({ ...b, backBy }, d, {
      cycleStartedOn: now.cycle.startedOn,
      today: now.today,
      setAsideMinor,
      toSavingsMinor: d.toSavingsMinor,
    });
    if (!(await placesUsable(c, [{ placeId: b.placeId, currency: d.currency }]))) problems.push("place");
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    const at = new Date();
    const oldName = paybackName(d.personName);
    await db.batch([
      db
        .update(personDebt)
        .set({
          personName: b.personName,
          amountMinor: b.amountMinor,
          madeOn: b.madeOn,
          // Money lent leaves its place here; money borrowed lands with its income.
          placeId: d.direction === "lent" ? (b.placeId ?? null) : null,
          backBy: d.direction === "lent" ? backBy : null,
          updatedAt: at,
        })
        .where(and(mine(personDebt), eq(personDebt.id, id))),
      ...(d.direction === "borrowed" && d.incomeId
        ? [
            db
              .update(income)
              .set({ amountMinor: b.amountMinor, receivedOn: b.madeOn, placeId: b.placeId ?? null })
              .where(and(mine(income), eq(income.id, d.incomeId))),
          ]
        : []),
      // Paybacks still named after the old name follow the new one.
      ...(paybacks.some((k) => k.name === oldName)
        ? [
            db
              .update(commitment)
              .set({ name: paybackName(b.personName) })
              .where(and(mine(commitment), eq(commitment.personDebtId, id), eq(commitment.name, oldName))),
          ]
        : []),
    ]);
    return c.json({ ok: true as const });
  })
  .post("/people/:id/back", json(newBack), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    const now = await current(c);
    const d = (await personDebtLines(c)).find((x) => x.id === id);
    if (!now || !d) return c.json({ error: "not_found" as const }, 404);
    // Money kept for a payback (SAB-100): an open one of this cycle, due after the
    // expected salary day, in the entry's currency, with room for it.
    let keepRoom = 0;
    if (b.keep) {
      const k = await db.query.commitment.findFirst({
        where: and(mine(commitment), eq(commitment.id, b.keep.commitmentId)),
      });
      const paidRows = k
        ? await db.query.commitmentPayment.findMany({
            where: and(mine(commitmentPayment), eq(commitmentPayment.commitmentId, k.id)),
            columns: { amountMinor: true, currency: true, coversMinor: true, paidOn: true },
          })
        : [];
      if (
        k &&
        k.kind === "person_payback" &&
        k.state === "open" &&
        k.cycleId === now.cycle.id &&
        k.currency === d.currency &&
        !inThisCycle(k.dueOn, now.cycle.expectedSalaryOn)
      ) {
        keepRoom = keepRoomMinor({ ...k, payments: paidRows });
      }
    }
    const keepMinor = b.keep?.minor ?? 0;
    const problems: string[] = checkGotBack({ ...b, keepMinor }, d, keepRoom);
    if (b.keep && keepMinor <= 0 && !problems.includes("keep")) problems.push("keep");
    const receivedOn = b.receivedOn ?? now.today;
    if (!checkIncomeDay(receivedOn, { startedOn: now.cycle.startedOn, today: now.today })) {
      problems.push("received_on");
    }
    if (!(await placesUsable(c, [{ placeId: b.placeId, currency: d.currency }]))) problems.push("place");
    const again = () =>
      sentAgain(
        c,
        db.query.income.findFirst({ where: and(mine(income), eq(income.id, b.id)) }),
        (i) => i.personDebtId === id && i.amountMinor === b.amountMinor,
      );
    if (problems.length) {
      // All of it, sent again: the first one counts already, so it now looks like too much.
      const sent = await again();
      return sent.status === 200 ? sent : c.json({ error: "invalid" as const, problems }, 400);
    }
    const keptForId = b.keep && keepMinor > 0 ? b.keep.commitmentId : null;
    try {
      await db.batch([
        db.insert(income).values({
          id: b.id,
          userId,
          cycleId: now.cycle.id,
          kind: "paid_back",
          currency: d.currency,
          amountMinor: b.amountMinor,
          toSavingsMinor: b.toSavingsMinor,
          receivedOn,
          personDebtId: id,
          placeId: b.placeId ?? null,
          keptForId,
          keptMinor: keptForId ? keepMinor : 0,
        }),
        ...(keptForId
          ? [
              db
                .update(commitment)
                .set({ keptMinor: sql`${commitment.keptMinor} + ${keepMinor}` })
                .where(and(mine(commitment), eq(commitment.id, keptForId))),
            ]
          : []),
      ]);
    } catch {
      return again();
    }
    return c.json({ ok: true as const }, 201);
  })
  .patch("/people/:id/back/:incomeId", json(changeBack), async (c) => {
    const { db, mine } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    const now = await current(c);
    const d = (await personDebtLines(c)).find((x) => x.id === id);
    const old = await db.query.income.findFirst({
      where: and(mine(income), eq(income.id, c.req.param("incomeId"))),
    });
    if (!now || !d || !old || old.kind !== "paid_back" || old.personDebtId !== id) {
      return c.json({ error: "not_found" as const }, 404);
    }
    // Ended cycles are locked, like every record (spec 4).
    if (old.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    const problems: string[] = checkGotBackChange(b, d, {
      amountMinor: old.amountMinor,
      keptMinor: old.keptMinor ?? 0,
    });
    if (!(await placesUsable(c, [{ placeId: b.placeId, currency: d.currency }]))) problems.push("place");
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    const byMinor = b.toSavingsMinor - old.toSavingsMinor;
    const kept = await goalsKept(c, [{ currency: old.currency, amountMinor: byMinor }], b.lower);
    if (kept.refused) return c.json(kept.refused, 409);
    const change = db
      .update(income)
      .set({ amountMinor: b.amountMinor, toSavingsMinor: b.toSavingsMinor, placeId: b.placeId ?? null })
      .where(and(mine(income), eq(income.id, old.id)));
    await db.batch([change, ...kept.writes]);
    return c.json({ ok: true as const, lowered: kept.lowered });
  })
  .post("/people/:id/payback", json(newPayback), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    const now = await current(c);
    const d = (await personDebtLines(c)).find((x) => x.id === id);
    if (!now || !d) return c.json({ error: "not_found" as const }, 404);
    const open = await db.query.commitment.findMany({
      where: and(
        mine(commitment),
        eq(commitment.personDebtId, id),
        eq(commitment.cycleId, now.cycle.id),
        eq(commitment.state, "open"),
      ),
    });
    const payments = open.length
      ? await db.query.commitmentPayment.findMany({
          where: and(
            mine(commitmentPayment),
            inArray(
              commitmentPayment.commitmentId,
              open.map((k) => k.id),
            ),
          ),
        })
      : [];
    const setAsideMinor = open.reduce(
      (t, k) => t + stillToPayMinor({ ...k, payments: payments.filter((p) => p.commitmentId === k.id) }),
      0,
    );
    const problems = checkPayback(b, d, { cycleStartedOn: now.cycle.startedOn, setAsideMinor });
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    try {
      await db.insert(commitment).values({
        id: b.id,
        userId,
        cycleId: now.cycle.id,
        name: paybackName(d.personName),
        kind: "person_payback",
        currency: d.currency,
        plannedMinor: b.plannedMinor,
        dueOn: b.dueOn,
        personDebtId: id,
      });
    } catch {
      return c.json({ error: "conflict" as const }, 409);
    }
    return c.json({ ok: true as const, cycleId: now.cycle.id }, 201);
  })
  .patch("/people/:id", json(settle), async (c) => {
    const { db, mine } = c.var;
    const b = c.req.valid("json");
    const id = c.req.param("id");
    const now = await current(c);
    const d = await db.query.personDebt.findFirst({ where: and(mine(personDebt), eq(personDebt.id, id)) });
    if (!now || !d) return c.json({ error: "not_found" as const }, 404);
    if (b.settled === (d.settledOn !== null)) return c.json({ ok: true as const });
    // One time for every row it changes: Undo of Settled reopens just the paybacks it finished.
    const at = new Date();
    const thisCycle = (state: "open" | "finished") =>
      and(
        mine(commitment),
        eq(commitment.personDebtId, id),
        eq(commitment.cycleId, now.cycle.id),
        eq(commitment.state, state),
      );
    await db.batch([
      db
        .update(personDebt)
        .set({ settledOn: b.settled ? now.today : null, updatedAt: at })
        .where(and(mine(personDebt), eq(personDebt.id, id))),
      b.settled
        ? // Nothing more is paid back: this cycle's open paybacks are finished, their money free again.
          db.update(commitment).set({ state: "finished", updatedAt: at }).where(thisCycle("open"))
        : // Undo: the paybacks Settled finished, untouched since.
          db
            .update(commitment)
            .set({ state: "open" })
            .where(and(thisCycle("finished"), eq(commitment.updatedAt, d.updatedAt))),
    ]);
    return c.json({ ok: true as const });
  });
