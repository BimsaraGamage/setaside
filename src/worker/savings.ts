import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod";
import {
  checkFromGoal,
  checkGoalSpend,
  checkIncome,
  checkIncomeChange,
  checkIncomeDay,
  checkSavingsMove,
  notEnteredIncomes,
  placeUsable,
  savingsTotal,
  takeFromCounted,
} from "../money";
import {
  commitment,
  commitmentPayment,
  conversion,
  income,
  instalmentPlan,
  planExtraPayment,
  prepayment,
  savingsMovement,
  settings,
} from "./db/schema";
import { countedWith } from "./free-money";
import { fromGoal, goneBody, lowerGoals, lowerWith, unlowerWith } from "./from-goal";
import { goalsKept } from "./goals-kept";
import { json } from "./json";
import { placeId } from "./place-use";
import { GOALS_SAVED, type GoalsSavedRow, goalsSavedOf } from "./savings-goals";
import { sentAgain } from "./sent-again";
import { SAVINGS_SQL } from "./today-read";
import type { SignedIn } from "./user-check";
import { type Read, readForWrite } from "./write-read";

/** One line of the Savings movements list; `amountMinor` below zero is money out. */
export interface SavingsLine {
  id: string;
  kind:
    | "put_in"
    | "take_out"
    | "from_free"
    | "income"
    | "leftover"
    | "set_aside"
    | "prepayment"
    | "payback"
    | "rate_gain"
    | "plan_extra"
    | "goal_spend"
    | "gone";
  cycleId: string;
  currency: string;
  amountMinor: number;
  on: string;
  /** The commitment's name for a set-aside or payback moved; the prepayment's or plan's name. */
  name: string | null;
  /** Take out "from a goal" (SAB-69): the goal it took from; a goal spend's goal (SAB-75); left out when none. */
  goalId?: string;
  /** What a goal spend bought ("Flights", SAB-75); left out on every other kind. */
  note?: string;
}

/**
 * Every movement into and out of savings, all cycles, newest first (spec 5):
 * Put in and Take out, extra income sent to savings, leftover saved on salary
 * day, savings set-asides moved, prepayments (out) and their paybacks moved (in),
 * rate gains on conversions (item 16, in the spending currency).
 * Totals are worked out from it with the money rules.
 */
export async function savingsLines(c: { var: SignedIn["Variables"] }): Promise<SavingsLine[]> {
  const { db, mine } = c.var;
  const moves = await db
    .select({
      id: savingsMovement.id,
      kind: savingsMovement.kind,
      cycleId: savingsMovement.cycleId,
      currency: savingsMovement.currency,
      amountMinor: savingsMovement.amountMinor,
      movedOn: savingsMovement.movedOn,
      name: prepayment.name,
      planName: instalmentPlan.name,
      goalId: savingsMovement.goalId,
      note: savingsMovement.note,
    })
    .from(savingsMovement)
    .leftJoin(prepayment, and(eq(prepayment.id, savingsMovement.prepaymentId), mine(prepayment)))
    // Pay extra on a plan from savings (item 19): its extra payment has the same id.
    .leftJoin(planExtraPayment, and(eq(planExtraPayment.id, savingsMovement.id), mine(planExtraPayment)))
    .leftJoin(instalmentPlan, and(eq(instalmentPlan.id, planExtraPayment.planId), mine(instalmentPlan)))
    .where(mine(savingsMovement));
  const incomes = await db.query.income.findMany({
    where: and(mine(income), gt(income.toSavingsMinor, 0)),
    columns: { id: true, kind: true, cycleId: true, currency: true, toSavingsMinor: true, receivedOn: true },
  });
  const setAsides = await db
    .select({
      id: commitmentPayment.id,
      cycleId: commitment.cycleId,
      currency: commitmentPayment.currency,
      amountMinor: commitmentPayment.amountMinor,
      on: commitmentPayment.paidOn,
      name: commitment.name,
      kind: commitment.kind,
    })
    .from(commitmentPayment)
    .innerJoin(commitment, eq(commitment.id, commitmentPayment.commitmentId))
    .where(
      and(
        mine(commitmentPayment),
        mine(commitment),
        inArray(commitment.kind, ["savings", "savings_payback"]),
      ),
    )
    .orderBy(desc(commitmentPayment.paidOn));
  const gains = await db.query.conversion.findMany({
    where: and(mine(conversion), gt(conversion.gainMinor, 0)),
    columns: { id: true, cycleId: true, gainMinor: true, doneOn: true },
  });
  const spendingCurrency = gains.length
    ? (await db.query.settings.findFirst({ where: mine(settings), columns: { spendingCurrency: true } }))
        ?.spendingCurrency
    : undefined;
  return savingsLinesOf({ moves, incomes, setAsides, gains }, spendingCurrency);
}

/** The rows `savingsLines` reads (Today reads the same in its one batch, `today-read.ts`). */
export interface SavingsRows {
  moves: {
    id: string;
    kind: (typeof savingsMovement.$inferSelect)["kind"];
    cycleId: string;
    currency: string;
    amountMinor: number;
    movedOn: string;
    name: string | null;
    planName: string | null;
    goalId: string | null;
    note: string | null;
  }[];
  /** Incomes with part sent to savings. */
  incomes: {
    id: string;
    kind: (typeof income.$inferSelect)["kind"];
    cycleId: string;
    currency: string;
    toSavingsMinor: number;
    receivedOn: string;
  }[];
  /** Payments on savings and savings payback commitments, newest first. */
  setAsides: {
    id: string;
    cycleId: string;
    currency: string;
    amountMinor: number;
    on: string;
    name: string;
    kind: (typeof commitment.$inferSelect)["kind"];
  }[];
  /** Conversions with a rate gain. */
  gains: { id: string; cycleId: string; gainMinor: number; doneOn: string }[];
}

/**
 * The savings statements for `readForWrite` (SAB-72): a write that checks against
 * today's savings reads them in the same one batch as its other checks, instead of
 * `savingsLines` (Drizzle reads one after another).
 */
export const SAVINGS_READS = {
  savingsMoves: [SAVINGS_SQL.savingsMoves],
  savingsIncomes: [SAVINGS_SQL.savingsIncomes],
  savingsSetAsides: [SAVINGS_SQL.savingsSetAsides],
  savingsGains: [SAVINGS_SQL.savingsGains],
} as const satisfies Record<string, Read>;

/** The rows `SAVINGS_READS` gives. */
export type SavingsReadRows = {
  savingsMoves: SavingsRows["moves"];
  savingsIncomes: SavingsRows["incomes"];
  savingsSetAsides: SavingsRows["setAsides"];
  savingsGains: SavingsRows["gains"];
};

/** Savings lines from `SAVINGS_READS`' rows (the same lines `savingsLines` gives). */
export function savingsLinesFrom(r: SavingsReadRows, spendingCurrency: string): SavingsLine[] {
  return savingsLinesOf(
    {
      moves: r.savingsMoves,
      incomes: r.savingsIncomes,
      setAsides: r.savingsSetAsides,
      gains: r.savingsGains,
    },
    spendingCurrency,
  );
}

/** Savings lines from their rows, newest first; rate gains need the spending currency. */
export function savingsLinesOf(
  { moves, incomes, setAsides, gains }: SavingsRows,
  spendingCurrency: string | undefined,
): SavingsLine[] {
  const lines: SavingsLine[] = [
    ...moves.flatMap((m) =>
      m.kind === "put_in" ||
      m.kind === "take_out" ||
      m.kind === "from_free" ||
      m.kind === "prepayment" ||
      m.kind === "plan_extra" ||
      m.kind === "goal_spend" ||
      m.kind === "gone"
        ? [
            {
              id: m.id,
              kind: m.kind,
              cycleId: m.cycleId,
              currency: m.currency,
              amountMinor: m.amountMinor,
              on: m.movedOn,
              name: m.kind === "prepayment" ? m.name : m.kind === "plan_extra" ? m.planName : null,
              ...(m.goalId ? { goalId: m.goalId } : {}),
              ...(m.kind === "goal_spend" && m.note ? { note: m.note } : {}),
            },
          ]
        : [],
    ),
    ...incomes.map((i) => ({
      id: i.id,
      // Last cycle's leftover saved on salary day (item 12), or extra income.
      kind: i.kind === "leftover" ? ("leftover" as const) : ("income" as const),
      cycleId: i.cycleId,
      currency: i.currency,
      amountMinor: i.toSavingsMinor,
      on: i.receivedOn,
      name: null,
    })),
    ...setAsides.map(({ kind, ...p }) => ({
      ...p,
      kind: kind === "savings_payback" ? ("payback" as const) : ("set_aside" as const),
    })),
    ...(spendingCurrency
      ? gains.map((g) => ({
          id: g.id,
          kind: "rate_gain" as const,
          cycleId: g.cycleId,
          currency: spendingCurrency,
          amountMinor: g.gainMinor,
          on: g.doneOn,
          name: null,
        }))
      : []),
  ];
  return lines.sort((a, b) => (a.on === b.on ? (a.id < b.id ? 1 : -1) : a.on < b.on ? 1 : -1));
}

const newMove = z.object({
  id: z.uuid(),
  /**
   * `goal_spend`: Spend from this goal (SAB-75), straight out of savings, not via free money.
   * `gone`: Lower savings (SAB-136), money the places do not hold; it reaches no free money either.
   */
  kind: z.enum(["put_in", "take_out", "goal_spend", "gone"]),
  /** Either of the user's currencies (spec 8); none: the spending currency. */
  currency: z.string().optional(),
  /** Above zero; a take-out is stored below zero. */
  amountMinor: z.number().int(),
  /**
   * Put in: the place the money went into (SAB-52); a goal spend: the place it was paid from. A
   * take-out stays where it is: it takes none.
   */
  placeId,
  /**
   * Take out "from a goal" (SAB-69): one of the user's goals in its currency; none takes from no goal.
   * A goal spend needs one: the goal it spends from (its currency is the goal's).
   */
  goalId: z.uuid().nullish(),
  /**
   * A take-out past what is in no goal (SAB-134): the goal the rest comes from and how much it goes
   * down by; `goalId` instead takes the whole amount from its goal. Lower savings (SAB-136) says a
   * goal only here, the whole amount too: the goal goes down, nothing was taken out of it.
   */
  fromGoal,
  /** A goal spend's note ("Flights"), required there; ignored on the other kinds. */
  note: z.string().optional(),
  /** Its own day when an Undo of a remove puts it back (SAB-138); none: today. */
  movedOn: z.string().optional(),
});

const newIncome = z.object({
  id: z.uuid(),
  kind: z.string(),
  /** Either of the user's currencies (spec 8); none: the spending currency. */
  currency: z.string().optional(),
  amountMinor: z.number().int(),
  toSavingsMinor: z.number().int(),
  /** The place the money landed in (SAB-52), the part sent to savings too; null moves no place. */
  placeId,
  /** Who or what it came from (SAB-90); blank is none. */
  note: z.string().nullish(),
  /** Its own day when an Undo of a delete puts it back (SAB-90); none: today. */
  receivedOn: z.string().optional(),
  /**
   * It is money counted already as "Money not entered" (SAB-129): that much of it goes, so
   * nothing counts twice. The places hold it already, so it moves none.
   */
  counted: z.boolean().optional(),
});

/** Edit an income in place (SAB-112): the same fields as Add income; its id and day stay. */
const changeIncome = newIncome
  .omit({ id: true, receivedOn: true, counted: true })
  .extend({ lower: lowerGoals });

/** This cycle's extra income, to find money counted already (SAB-129). */
type ExtraRow = Pick<
  typeof income.$inferSelect,
  "id" | "kind" | "currency" | "amountMinor" | "toSavingsMinor" | "note" | "placeId"
>;
const EXTRAS_NOW = `select id, kind, currency, amount_minor as amountMinor, to_savings_minor as toSavingsMinor,
  note, place_id as placeId from income where user_id = ?1 and kind = 'extra'
  and cycle_id = (select id from cycle where user_id = ?1
    order by started_on desc, created_at desc limit 1) order by created_at, id`;

/** The income an edit changes (SAB-112), for `readForWrite`; `?2` is its id. */
const INCOME_NOW = `select cycle_id as cycleId, kind, currency, amount_minor as amountMinor,
  to_savings_minor as toSavingsMinor from income where user_id = ?1 and id = ?2`;

interface IncomeNowRow {
  cycleId: string;
  kind: string;
  currency: string;
  amountMinor: number;
  toSavingsMinor: number;
}

/** The place a Put in names (SAB-52), for `readForWrite`; `?2` is its id (null: none). */
const PLACE = `select id, currency, archived from place where user_id = ?1 and id = ?2`;

interface PlaceRow {
  id: string;
  currency: string;
  archived: number;
}

/** The savings movements an Undo deletes; the other kinds go with their own rows. */
const UNDONE_HERE = ["put_in", "take_out", "goal_spend", "from_free", "gone"];

/** A savings movement or an income an Undo deletes (SAB-78), for `readForWrite`; `?2` is its id. */
const MOVEMENT = `select m.cycle_id as cycleId, m.kind, m.moved_on as movedOn, m.place_id as placeId, m.currency, m.amount_minor as savedMinor, m.goal_id as goalId,
    w.goal_id as fromGoalId, w.amount_minor as fromGoalMinor
  from savings_movement m left join goal_lowered w on w.id = m.id and w.user_id = ?1
  where m.user_id = ?1 and m.id = ?2`;
const INCOME = `select cycle_id as cycleId, kind, currency, to_savings_minor as savedMinor, kept_for_id as keptForId, kept_minor as keptMinor
  from income where user_id = ?1 and id = ?2`;

interface OldRow {
  cycleId: string;
  kind: string;
  /** A movement's own day and place, for the Undo of its remove (SAB-138). */
  movedOn?: string;
  placeId?: string | null;
  currency: string;
  /** What it put in savings; a take-out is below zero. */
  savedMinor: number;
  /** A movement's own goal (SAB-69), and the goal its rest came from (SAB-134). */
  goalId?: string | null;
  fromGoalId?: string | null;
  fromGoalMinor?: number | null;
  /** An income: money kept for a payback (SAB-100), taken back off it when the income goes. */
  keptForId?: string | null;
  keptMinor?: number;
}

/**
 * Savings and Add income (backlog item 10, spec 5): Put in, Take out (into free
 * money) and extra income (or loan money received as cash, item 19) split to savings and free money, dated today in the
 * current cycle. Deletes are the toasts' Undo, current cycle only; one that goals count on
 * is refused until the goals go down with it (`goalsKept`, SAB-135). Income and Put
 * in may name the place the money landed in (SAB-52). A take-out may name the
 * savings goal it takes from (SAB-69); its Undo puts it back toward the goal. Past what
 * is in no goal it has to: the whole of it, or the rest (`fromGoal`, SAB-134). A
 * goal spend (SAB-75) is money spent on a goal straight out of savings, not via
 * free money: it names its goal, a note and maybe the place it was paid from.
 * Lower savings (SAB-136) says savings the places do not hold are gone: out of
 * savings and out of the app, with the same goal rules as a take-out.
 * The phone works out every number with the money rules.
 */
export const savings = new Hono<SignedIn>()
  .post("/savings-movements", json(newMove), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const goalSpend = b.kind === "goal_spend";
    const gone = b.kind === "gone";
    const takeOut = b.kind === "take_out" || goalSpend || gone;
    // Taken out into free money, the money stays in its place (spec 6); a goal spend leaves its
    // place; money that is gone was in none (SAB-136).
    const inPlace = b.kind === "take_out" || gone ? null : (b.placeId ?? null);
    const from = goalSpend || !takeOut || b.goalId ? null : (b.fromGoal ?? null);
    // All of it from one goal is a take-out from that goal (SAB-69); savings gone only lower it.
    const allOfIt = !gone && from?.amountMinor === b.amountMinor;
    const goalId = b.goalId ?? (allOfIt && from ? from.goalId : null);
    const part = allOfIt ? null : from;
    const note = goalSpend ? (b.note ?? "").trim() : null;
    // One D1 batch for every read (SAB-73): a take-out from a goal made ~10 D1 calls.
    // Savings and the goals only for money out.
    const { now, places, saved, ...r } = await readForWrite<
      Partial<SavingsReadRows> & { places: PlaceRow[]; saved?: GoalsSavedRow[] }
    >(c, {
      ...(takeOut ? { ...SAVINGS_READS, saved: [GOALS_SAVED] as const } : {}),
      places: [PLACE, inPlace],
    });
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const goals = goalsSavedOf(saved ?? []);
    const goal = goals.find((g) => g.id === goalId);
    // A goal spend is in its goal's currency (SAB-75).
    const currency = (goalSpend ? goal?.currency : undefined) ?? b.currency ?? now.settings.spendingCurrency;
    const totalMinor = takeOut
      ? savingsTotal(savingsLinesFrom(r as SavingsReadRows, now.settings.spendingCurrency), currency)
      : 0;
    const problems: string[] = goalSpend
      ? !goal
        ? ["goal"]
        : checkGoalSpend({ currency, amountMinor: b.amountMinor, note: note ?? "" }, goal, totalMinor)
      : checkSavingsMove(
          { ...b, kind: takeOut ? "take_out" : "put_in", currency, totalMinor },
          now.currencies,
        );
    if (
      inPlace &&
      !placeUsable(
        inPlace,
        currency,
        places.map((p) => ({ ...p, archived: Number(p.archived) === 1 })),
      )
    ) {
      problems.push("place");
    }
    if (gone && b.goalId) problems.push("goal");
    else if (b.kind === "take_out" || gone) {
      const whole = goalId ? { goalId, amountMinor: b.amountMinor } : null;
      problems.push(
        ...checkFromGoal({ currency, amountMinor: b.amountMinor, from: whole ?? part }, goals, totalMinor),
      );
    } else if (goalId && !goalSpend) problems.push("goal");
    const movedOn = b.movedOn ?? now.today;
    if (!checkIncomeDay(movedOn, { startedOn: now.cycle.startedOn, today: now.today })) {
      problems.push("moved_on");
    }
    const again = () =>
      sentAgain(
        c,
        db.query.savingsMovement.findFirst({
          where: and(mine(savingsMovement), eq(savingsMovement.id, b.id)),
        }),
        (m) =>
          m.kind === b.kind && m.currency === currency && Math.abs(m.amountMinor) === Math.abs(b.amountMinor),
      );
    if (problems.length) {
      // All of it, sent again: the first one counts already, so it now looks like too much.
      const sent = await again();
      return sent.status === 200 ? sent : c.json({ error: "invalid" as const, problems }, 400);
    }
    try {
      await db.batch([
        db.insert(savingsMovement).values({
          id: b.id,
          userId,
          cycleId: now.cycle.id,
          currency,
          amountMinor: takeOut ? -b.amountMinor : b.amountMinor,
          kind: b.kind,
          movedOn,
          placeId: inPlace,
          goalId,
          note,
        }),
        ...lowerWith(db, { movementId: b.id, userId, on: now.today, from: part }),
      ]);
    } catch {
      // The id is already in use.
      return again();
    }
    return c.json({ ok: true as const }, 201);
  })
  .delete("/savings-movements/:id", json(goneBody), async (c) => {
    const { db, mine } = c.var;
    const id = c.req.param("id");
    // One D1 batch for the checks (SAB-78): `current()` and a Drizzle read were 3 D1 calls.
    const { now, olds } = await readForWrite<{ olds: OldRow[] }>(c, { olds: [MOVEMENT, id] });
    const old = olds[0];
    if (!now || !old || !UNDONE_HERE.includes(old.kind)) {
      return c.json({ error: "not_found" as const }, 404);
    }
    if (old.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    const goal = old.goalId
      ? { goalId: old.goalId, amountMinor: -old.savedMinor }
      : old.fromGoalId
        ? { goalId: old.fromGoalId, amountMinor: old.fromGoalMinor ?? 0 }
        : null;
    const change = { currency: old.currency, amountMinor: -old.savedMinor, goal };
    const kept = await goalsKept(c, [change], c.req.valid("json").lower);
    if (kept.refused) return c.json(kept.refused, 409);
    const deleted = db.delete(savingsMovement).where(and(mine(savingsMovement), eq(savingsMovement.id, id)));
    // Money counted with a send of free money (SAB-129) goes with it.
    if (old.kind === "from_free") {
      await db.batch([deleted, db.delete(income).where(countedWith(mine(income), id)), ...kept.writes]);
    } else if (old.kind === "take_out" || old.kind === "gone") {
      // The goal its rest came from gets it back (SAB-134).
      await db.batch([deleted, unlowerWith(c.var, id), ...kept.writes]);
    } else await db.batch([deleted, ...kept.writes]);
    const was = { movedOn: old.movedOn, placeId: old.placeId ?? null };
    return c.json({ ok: true as const, lowered: kept.lowered, was });
  })
  .post("/incomes", json(newIncome), async (c) => {
    const { db, userId, mine } = c.var;
    const b = c.req.valid("json");
    const { counted, ...asked } = b;
    const { now, places, extras } = await readForWrite<{ places: PlaceRow[]; extras: ExtraRow[] }>(c, {
      places: [PLACE, b.placeId ?? null],
      extras: [EXTRAS_NOW],
    });
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const row = {
      ...asked,
      placeId: counted ? null : asked.placeId,
      currency: b.currency ?? now.settings.spendingCurrency,
      note: b.note?.trim() || null,
      receivedOn: b.receivedOn ?? now.today,
    };
    const problems: string[] = checkIncome(row, now.currencies);
    if (!checkIncomeDay(row.receivedOn, { startedOn: now.cycle.startedOn, today: now.today })) {
      problems.push("received_on");
    }
    // Borrowed money and money paid back go with their person entry (item 20, /api/people).
    if (row.kind === "borrowed" || row.kind === "paid_back") problems.push("kind");
    if (
      row.placeId &&
      !placeUsable(
        row.placeId,
        row.currency,
        places.map((p) => ({ ...p, archived: Number(p.archived) === 1 })),
      )
    ) {
      problems.push("place");
    }
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    const taken = counted ? takeFromCounted(notEnteredIncomes(extras, row.currency), row.amountMinor) : [];
    try {
      const entered = db.insert(income).values({
        ...row,
        // Checked above: extra income or loan money received as cash (item 19).
        kind: row.kind as "extra" | "loan",
        placeId: row.placeId ?? null,
        userId,
        cycleId: now.cycle.id,
      });
      await db.batch([
        entered,
        ...taken.map(({ income: i, leftMinor }) =>
          leftMinor > 0
            ? db
                .update(income)
                .set({ amountMinor: leftMinor })
                .where(and(mine(income), eq(income.id, i.id)))
            : db.delete(income).where(and(mine(income), eq(income.id, i.id))),
        ),
      ]);
    } catch {
      // The id is already in use.
      return sentAgain(
        c,
        db.query.income.findFirst({ where: and(mine(income), eq(income.id, b.id)) }),
        (i) => i.kind === row.kind && i.currency === row.currency && i.amountMinor === row.amountMinor,
      );
    }
    return c.json({ ok: true as const }, 201);
  })
  .patch("/incomes/:id", json(changeIncome), async (c) => {
    const { db, mine } = c.var;
    const id = c.req.param("id");
    const { lower, ...b } = c.req.valid("json");
    // One D1 batch for every read (SAB-73): the income, savings now and the place named.
    const { now, olds, places, ...r } = await readForWrite<
      SavingsReadRows & { olds: IncomeNowRow[]; places: PlaceRow[] }
    >(c, { ...SAVINGS_READS, olds: [INCOME_NOW, id], places: [PLACE, b.placeId ?? null] });
    const old = olds[0];
    // Only extra income and loan money (SAB-112): the other kinds carry person or payback links.
    if (!now || !old || (old.kind !== "extra" && old.kind !== "loan")) {
      return c.json({ error: "not_found" as const }, 404);
    }
    if (old.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    const row = {
      ...b,
      currency: b.currency ?? now.settings.spendingCurrency,
      note: b.note?.trim() || null,
      placeId: b.placeId ?? null,
    };
    const savedMinor = savingsTotal(
      savingsLinesFrom(r as SavingsReadRows, now.settings.spendingCurrency),
      old.currency,
    );
    const problems: string[] = checkIncomeChange(old, row, savedMinor, now.currencies);
    if (
      row.placeId &&
      !placeUsable(
        row.placeId,
        row.currency,
        places.map((p) => ({ ...p, archived: Number(p.archived) === 1 })),
      )
    ) {
      problems.push("place");
    }
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    const kept = await goalsKept(
      c,
      [
        { currency: old.currency, amountMinor: -old.toSavingsMinor },
        { currency: row.currency, amountMinor: row.toSavingsMinor },
      ],
      lower,
    );
    if (kept.refused) return c.json(kept.refused, 409);
    const change = db
      .update(income)
      .set({
        kind: row.kind as "extra" | "loan",
        currency: row.currency,
        amountMinor: row.amountMinor,
        toSavingsMinor: row.toSavingsMinor,
        placeId: row.placeId,
        note: row.note,
      })
      .where(and(mine(income), eq(income.id, id)));
    await db.batch([change, ...kept.writes]);
    return c.json({ ok: true as const, lowered: kept.lowered });
  })
  .delete("/incomes/:id", json(goneBody), async (c) => {
    const { db, mine } = c.var;
    const id = c.req.param("id");
    const { now, olds } = await readForWrite<{ olds: OldRow[] }>(c, { olds: [INCOME, id] });
    const old = olds[0];
    // Salary and opening money are changed on salary day and first use, not here; borrowed
    // money goes with its person entry (item 20). Got it back (`paid_back`) is undone here.
    if (!now || !old || (old.kind !== "extra" && old.kind !== "loan" && old.kind !== "paid_back")) {
      return c.json({ error: "not_found" as const }, 404);
    }
    if (old.cycleId !== now.cycle.id) return c.json({ error: "locked" as const }, 409);
    const change = { currency: old.currency, amountMinor: -old.savedMinor };
    const kept = await goalsKept(c, [change], c.req.valid("json").lower);
    if (kept.refused) return c.json(kept.refused, 409);
    const keptMinor = old.keptMinor ?? 0;
    await db.batch([
      db.delete(income).where(and(mine(income), eq(income.id, id))),
      // Money it kept for a payback (SAB-100) goes with it.
      ...(old.keptForId && keptMinor > 0
        ? [
            db
              .update(commitment)
              .set({ keptMinor: sql`max(0, ${commitment.keptMinor} - ${keptMinor})` })
              .where(and(mine(commitment), eq(commitment.id, old.keptForId))),
          ]
        : []),
      ...kept.writes,
    ]);
    return c.json({ ok: true as const, lowered: kept.lowered });
  });
