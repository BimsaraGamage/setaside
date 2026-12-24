import { and, eq, gt, inArray, isNotNull, ne, or, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { Hono } from "hono";
import * as z from "zod";
import {
  broughtIn,
  broughtInSalary,
  type ClosingEntries,
  checkCycleClose,
  checkExpectedSalaryDay,
  checkRecurring,
  checkSalaryAmount,
  checkSalaryDay,
  commitmentRoomMinor,
  goalRoomMinor,
  isComingUp,
  isUsersCurrency,
  keptCarriedMinor,
  leftoverOf,
  paidItOn,
  placeUsable,
  salaryCarriedOf,
  salaryLeftoverOf,
  staysInPlaces,
  stillToPayMinor,
  unpaidAtEnd,
  usualDayOf,
} from "../money";
import { current } from "./current";
import {
  card,
  commitment,
  commitmentPayment,
  conversion,
  countingRate,
  cycle,
  cycleClose,
  dayChoice,
  income,
  instalmentPlan,
  personDebt,
  planExtraPayment,
  pot,
  potAllocation,
  prepayment,
  type RecurringBefore,
  recurringCommitment,
  type SalaryDayUndo,
  savingsGoal,
  savingsMovement,
  spend,
} from "./db/schema";
import { type Write, writeBatch } from "./fixed-write";
import { lowerGoals } from "./from-goal";
import { goalsKept } from "./goals-kept";
import { json } from "./json";
import { placeId } from "./place-use";
import {
  ENTRIES_READS,
  type EntriesRows,
  entriesFrom,
  type SalaryDayRows,
  salaryDayReads,
  templateBefore,
} from "./salary-day-read";
import { goalSavedOf } from "./savings-goals";
import { bool } from "./today-read";
import type { SignedIn } from "./user-check";
import { readForWrite } from "./write-read";

const name = z.string().transform((n) => n.trim());

// Salary day's writes as fixed SQL (SAB-98, rules in `fixed-write.ts`): `?1` the user, the row's
// id `?2`, its other values in order, the one time salary day stamps every row with last.
const INSERT_CYCLE = `insert into cycle (id, user_id, started_on, expected_salary_on, reserve_rate,
  created_at, updated_at) values (?2, ?1, ?3, ?4, ?5, ?6, ?6)`;
const INSERT_INCOME = `insert into income (id, user_id, cycle_id, kind, currency, amount_minor,
  to_savings_minor, received_on, place_id, created_at, updated_at)
  values (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`;
const INSERT_COUNTING_RATE = `insert into counting_rate (id, user_id, rate, set_at, created_at, updated_at)
  values (?2, ?1, ?3, ?4, ?4, ?4)`;
const INSERT_TEMPLATE = `insert into recurring_commitment (id, user_id, currency, name, kind,
  usual_amount_minor, usual_day, card_id, created_at, updated_at)
  values (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`;
const UPDATE_TEMPLATE = `update recurring_commitment set name = ?3, kind = ?4, usual_amount_minor = ?5,
  usual_day = ?6, card_id = ?7, updated_at = ?8 where user_id = ?1 and id = ?2`;
const DELETE_TEMPLATE = `delete from recurring_commitment where user_id = ?1 and id = ?2`;
const INSERT_COMMITMENT = `insert into commitment (id, user_id, cycle_id, recurring_id, name, kind,
  currency, planned_minor, due_on, carried_from_id, prepayment_id, card_id, plan_id, person_debt_id,
  goal_id, created_at, updated_at, kept_minor)
  values (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?17)`;
const SET_STATE = `update commitment set state = ?3, updated_at = ?4 where user_id = ?1 and id = ?2`;
const INSERT_PAYMENT = `insert into commitment_payment (id, user_id, commitment_id, currency,
  amount_minor, paid_on, place_id, created_at, updated_at) values (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`;
const INSERT_CLOSE = `insert into cycle_close (id, user_id, cycle_id, next_cycle_id, currency,
  leftover_minor, leftover_correction_minor, leftover_to_savings_minor, overspend_choice, undo,
  created_at, updated_at) values (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)`;
const INSERT_POT = `insert into pot (id, user_id, name, currency, usual_amount_minor, created_at, updated_at)
  values (?2, ?1, ?3, ?4, ?5, ?6, ?6)`;
const INSERT_FROM_FREE = `insert into savings_movement (id, user_id, cycle_id, currency, amount_minor,
  kind, moved_on, goal_id, created_at, updated_at)
  values (?2, ?1, ?3, ?4, ?5, 'from_free', ?6, ?7, ?8, ?8)`;
const INSERT_ALLOCATION = `insert into pot_allocation (id, user_id, pot_id, cycle_id, amount_minor,
  created_at, updated_at) values (?2, ?1, ?3, ?4, ?5, ?6, ?6)`;

/** Step 3 (SAB-128): part of the leftover sent to this pot or commitment, on top of its typed amount. */
const extraMinor = z.number().int().min(0).default(0);

const salaryDayBody = z.object({
  cycleId: z.uuid(),
  incomeId: z.uuid(),
  salaryMinor: z.number().int(),
  receivedOn: z.string(),
  /** Step 1: the place the salary landed in (SAB-52), in the salary currency; null moves no place. */
  placeId,
  expectedSalaryOn: z.string(),
  /** Step 6, two currencies (spec 6, 8): a new counting rate; none keeps the current one. */
  countingRate: z.object({ id: z.uuid(), rate: z.string() }).nullish(),
  /** Step 4: this cycle's commitments. */
  commitments: z
    .array(
      z.object({
        id: z.uuid(),
        kind: z
          .enum(["bill", "savings", "savings_payback", "card_bill", "plan_payment", "person_payback"])
          .default("bill"),
        /** A plan payment: its instalment plan (item 19); a carried one keeps the plan of the one it carries on. */
        planId: z.uuid().nullish(),
        /** A card bill: its card (item 18); a carried one keeps the card of the one it carries on. */
        cardId: z.uuid().nullish(),
        /** A payback to savings: the prepayment it pays back (item 14). */
        prepaymentId: z.uuid().nullish(),
        /** A goal share (SAB-68): the savings goal it saves toward; a carried one keeps its goal. */
        goalId: z.uuid().nullish(),
        name,
        /** Either of the user's currencies (spec 8); none: the spending currency. */
        currency: z.string().optional(),
        plannedMinor: z.number().int(),
        extraMinor,
        dueOn: z.string(),
        /** The template it was filled from, or the one "Every cycle" makes. */
        recurringId: z.uuid().nullish(),
        /** Off on a filled one: it stops repeating (its template is deleted). */
        everyCycle: z.boolean().default(false),
        /** Last cycle's coming-up commitment it carries on. */
        carriedFromId: z.uuid().nullish(),
      }),
    )
    .max(100),
  /**
   * Step 4 (SAB-126): templates of filled ones removed from this cycle with "Every cycle"
   * unticked: they stop repeating too (deleted, as for a kept one switched off).
   */
  stopRepeating: z.array(z.uuid()).max(100).default([]),
  /** Step 5: each pot's amount this cycle; a pot id not yet known with a name is a new pot. */
  pots: z
    .array(
      z.object({
        id: z.uuid(),
        allocationId: z.uuid(),
        amountMinor: z.number().int(),
        extraMinor,
        name: name.optional(),
        /** A new pot's currency (spec 8); a known pot keeps its own. */
        currency: z.string().optional(),
        usualAmountMinor: z.number().int().optional(),
      }),
    )
    .max(50),
  /** Step 3 (SAB-128): parts of the leftover sent to savings goals, each a `from_free` movement. */
  goalSends: z
    .array(z.object({ id: z.uuid(), goalId: z.uuid(), amountMinor: z.number().int().positive() }))
    .max(50)
    .default([]),
  /** Steps 2 and 3: last cycle's leftover and unpaid commitments (item 12). */
  close: z.object({
    /** Two currencies: the income row for the salary currency's leftover (item 15). */
    salaryLeftoverIncomeId: z.uuid().optional(),
    /** Two currencies: the `cycle_close` row for the salary currency's leftover (item 16). */
    salaryCloseId: z.uuid().optional(),
    /**
     * Two currencies: dollars actually in hand (null keeps the dollar leftover; below zero: actually
     * overspent by) and sent to dollar savings.
     */
    salaryInHandMinor: z.number().int().nullable().default(null),
    salaryToSavingsMinor: z.number().int().default(0),
    /** The dollars' own choice (SAB-170); an app opened before it sends none, and never below zero. */
    salaryOverspend: z.enum(["take", "ignore"]).nullable().default(null),
    /** The `cycle_close` row and the new cycle's `leftover` income. */
    closeId: z.uuid(),
    leftoverIncomeId: z.uuid(),
    unpaid: z
      .array(
        z.object({
          id: z.uuid(),
          choice: z.enum(["paid", "carry", "drop"]),
          /** Carry: the new commitment's id. Paid it: the payment's id. */
          newId: z.uuid().nullish(),
          /** Paid it: the place it was paid from (SAB-52), in the commitment's currency; null moves no place. */
          placeId,
        }),
      )
      .max(100),
    inHandMinor: z.number().int().nullable(),
    toSavingsMinor: z.number().int(),
    overspend: z.enum(["take", "ignore"]).nullable(),
  }),
});

/** The current cycle's entries, as the money rules need them, read in one batch (SAB-74). */
export async function entriesOf(c: { var: SignedIn["Variables"] }) {
  const { now, ...r } = await readForWrite<EntriesRows>(c, ENTRIES_READS);
  if (!now) throw new Error("entries of a user not set up");
  return entriesFrom(r, now);
}

/** Every cycle page: the switch, or a template's own name, amount and day (SAB-144). */
const changeRecurring = z
  .object({ active: z.boolean(), name, usualAmountMinor: z.number().int(), usualDay: z.number().int() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

/** Undo of Remove: the template again, with the id it had. */
const recurringAgain = z.object({
  id: z.uuid(),
  name,
  kind: z.enum(["bill", "savings", "card_bill"]),
  currency: z.string(),
  usualAmountMinor: z.number().int(),
  usualDay: z.number().int(),
  active: z.boolean(),
  cardId: z.uuid().nullable(),
});

/**
 * Takes template `?2` out of Undo salary day's record (SAB-144): a removed one stays removed
 * when salary day is undone, instead of coming back as it was before salary day changed it.
 */
const FORGET_IN_UNDO = `update cycle_close set undo = json_set(undo, '$.templates',
    (select json_group_array(json(value)) from json_each(cycle_close.undo, '$.templates')
      where json_extract(value, '$.id') <> ?2))
  where user_id = ?1 and json_type(undo, '$.templates') = 'array'
    and exists (select 1 from json_each(cycle_close.undo, '$.templates') where json_extract(value, '$.id') = ?2)`;

/** Tables whose rows count as "something new entered" for Undo salary day. */
type Stamped =
  | typeof spend
  | typeof commitment
  | typeof commitmentPayment
  | typeof pot
  | typeof potAllocation
  | typeof dayChoice
  | typeof savingsMovement
  | typeof prepayment
  | typeof recurringCommitment
  | typeof conversion
  | typeof card
  | typeof instalmentPlan
  | typeof planExtraPayment
  | typeof personDebt
  | typeof income;

/**
 * Undo salary day's record for a cycle, while it is allowed (item 13, spec 2):
 * the cycle was started by salary day after item 13, and nothing has been
 * entered or changed since, in it or anywhere it touches, except the salary
 * amount and the expected salary day, which stay editable. Salary day stamps
 * every row it writes with the new cycle's `created_at`, so "newer" is any row
 * changed after that. Null when undo is not allowed. Today reads the same in
 * SQL (`UNDO_TABLES` in today-read.ts): a table added here goes there too.
 */
export async function undoRecord(
  c: { var: SignedIn["Variables"] },
  cur: { id: string; createdAt: Date },
): Promise<SalaryDayUndo | null> {
  const { db, mine } = c.var;
  const close = await db.query.cycleClose.findFirst({
    // The spending currency's row holds it; a second currency's row has none (item 16).
    where: and(mine(cycleClose), eq(cycleClose.nextCycleId, cur.id), isNotNull(cycleClose.undo)),
    columns: { undo: true },
  });
  if (!close?.undo) return null;
  const at = cur.createdAt;
  const any = (t: Stamped, more?: SQL) =>
    db
      .select({ id: t.id })
      .from(t)
      .where(and(mine(t), gt(t.updatedAt, at), more))
      .limit(1);
  const found = await db.batch([
    any(spend),
    any(commitment),
    any(commitmentPayment),
    any(pot),
    any(potAllocation),
    any(dayChoice),
    any(savingsMovement),
    any(prepayment),
    any(recurringCommitment),
    any(conversion),
    any(card),
    any(instalmentPlan),
    any(planExtraPayment),
    any(personDebt),
    // The salary amount stays editable during the current cycle (spec 2).
    any(income, or(ne(income.cycleId, cur.id), ne(income.kind, "salary"))),
  ]);
  return found.some((rows) => rows.length > 0) ? null : close.undo;
}

/**
 * What salary day `?2` put in savings (SAB-138): leftover saved, leftover sent to goals, and
 * its Paid it payments (`?3`, a JSON list of ids) on savings set-asides, a goal's share with its goal.
 */
const SAVED_THAT_DAY = `select currency, to_savings_minor as savedMinor, null as goalId, 0 as goalMinor
    from income where user_id = ?1 and cycle_id = ?2 and to_savings_minor > 0
  union all select currency, amount_minor, goal_id, amount_minor
    from savings_movement where user_id = ?1 and cycle_id = ?2
  union all select p.currency, p.amount_minor, k.goal_id,
      case when p.currency = k.currency then p.amount_minor else coalesce(p.covers_minor, 0) end
    from commitment_payment p join commitment k on k.id = p.commitment_id
    where p.user_id = ?1 and k.user_id = ?1 and k.kind in ('savings', 'savings_payback')
      and p.id in (select value from json_each(?3))`;

interface SavedRow {
  currency: string;
  savedMinor: number;
  goalId: string | null;
  goalMinor: number;
}

/**
 * Salary day (backlog item 11, spec 2, 3, 6): Start new cycle makes the new
 * cycle with its salary, commitments (filled from the recurring ones and last
 * cycle's coming-up ones) and pot amounts in one write; the old cycle ends and
 * is locked. Steps 2 and 3 (item 12) close the old cycle in the same write:
 * its unpaid commitments are paid, carried or dropped, and its leftover goes to
 * savings and the new cycle as the new cycle's `leftover` income. Also the Every cycle page's switch, changes and Remove.
 */
export const salaryDay = new Hono<SignedIn>()
  .post("/salary-day", json(salaryDayBody), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const carriedIds = b.commitments.flatMap((k) => (k.carriedFromId ? [k.carriedFromId] : []));
    const named = (pick: (k: (typeof b.commitments)[number]) => string | null | undefined) =>
      b.commitments.flatMap((k) => {
        const v = pick(k);
        return v ? [v] : [];
      });
    // Every check and the ending cycle's entries in one D1 batch (SAB-74); the write is the second call.
    const { now, ...r } = await readForWrite<SalaryDayRows>(
      c,
      salaryDayReads({
        carried: carriedIds,
        prepayments: named((k) => k.prepaymentId),
        cards: named((k) => k.cardId),
        plans: named((k) => k.planId),
        goals: [...named((k) => k.goalId), ...b.goalSends.map((s) => s.goalId)],
        places: [b.placeId, ...b.close.unpaid.map((u) => u.placeId)].flatMap((v) => (v ? [v] : [])),
        templates: [...named((k) => k.recurringId), ...b.stopRepeating],
      }),
    );
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const cur = now.settings.spendingCurrency;
    const myPots = r.pots.map((p) => ({ ...p, archived: bool(p.archived) }));
    const known = new Map(myPots.map((p) => [p.id, p]));
    const potRows = b.pots.map((p) => {
      const old = known.get(p.id);
      return {
        ...p,
        old,
        name: old?.name ?? p.name ?? "",
        currency: old?.currency ?? p.currency ?? cur,
        usualAmountMinor: old?.usualAmountMinor ?? p.usualAmountMinor ?? -1,
      };
    });
    const problems = checkSalaryDay(
      { ...b, countingRate: b.countingRate?.rate ?? null, pots: potRows },
      { today: now.today, cycleStartedOn: now.cycle.startedOn, ...now.currencies },
    );
    // A pot once only; a stopped pot is not set aside again.
    if (new Set(b.pots.map((p) => p.id)).size !== b.pots.length) problems.push("pot.twice");
    potRows.forEach((p, i) => {
      if (p.old?.archived) problems.push(`pot.${i}.archived`);
    });

    // Carried on: open commitments of the ending cycle due after its salary day, once each.
    const carried = r.carried;
    const comingUp = new Set(
      carried
        .filter((k) => k.cycleId === now.cycle.id && isComingUp(k, now.cycle.expectedSalaryOn))
        .map((k) => k.id),
    );
    if (new Set(carriedIds).size !== carriedIds.length || carriedIds.some((id) => !comingUp.has(id))) {
      problems.push("carried_from");
    }

    // Paybacks to savings (item 14): one of the user's prepayments, never Every cycle; a carried
    // one keeps the prepayment of the commitment it carries on.
    const carriedById = new Map(carried.map((k) => [k.id, k]));
    const prepaymentOf = (k: (typeof b.commitments)[number]) =>
      k.carriedFromId ? (carriedById.get(k.carriedFromId)?.prepaymentId ?? null) : (k.prepaymentId ?? null);
    const prepaymentIds = new Set(r.prepayments.map((p) => p.id));
    b.commitments.forEach((k, i) => {
      const linked = prepaymentOf(k);
      const payback = k.kind === "savings_payback";
      if (payback !== (linked !== null) || (payback && k.everyCycle)) problems.push(`commitment.${i}.kind`);
      else if (payback && !k.carriedFromId && !prepaymentIds.has(linked as string)) {
        problems.push(`commitment.${i}.prepayment`);
      }
    });

    // Card bills (item 18): one of the user's cards, in its currency; a carried one keeps its card.
    const cardOf = (k: (typeof b.commitments)[number]) =>
      k.carriedFromId ? (carriedById.get(k.carriedFromId)?.cardId ?? null) : (k.cardId ?? null);
    const myCards = r.cards;
    b.commitments.forEach((k, i) => {
      const linked = cardOf(k);
      const bill = k.kind === "card_bill";
      if (bill !== (linked !== null)) problems.push(`commitment.${i}.card`);
      else if (bill && !k.carriedFromId) {
        const found = myCards.find((x) => x.id === linked);
        if (!found || found.currency !== (k.currency ?? cur)) problems.push(`commitment.${i}.card`);
      }
    });

    // Plan payments (item 19): one of the user's plans not paid off, never Every cycle; a carried
    // one keeps the plan of the commitment it carries on.
    const planOf = (k: (typeof b.commitments)[number]) =>
      k.carriedFromId ? (carriedById.get(k.carriedFromId)?.planId ?? null) : (k.planId ?? null);
    const myPlans = r.plans;
    b.commitments.forEach((k, i) => {
      const linked = planOf(k);
      const payment = k.kind === "plan_payment";
      if (payment !== (linked !== null) || (payment && k.everyCycle)) problems.push(`commitment.${i}.plan`);
      else if (payment && !k.carriedFromId) {
        const found = myPlans.find((x) => x.id === linked);
        if (!found || found.paidOffOn || found.currency !== (k.currency ?? cur)) {
          problems.push(`commitment.${i}.plan`);
        }
      }
    });

    // Paybacks to a person (item 20): only last cycle's coming-up ones move on, keeping their entry.
    const personDebtOf = (k: (typeof b.commitments)[number]) =>
      k.carriedFromId ? (carriedById.get(k.carriedFromId)?.personDebtId ?? null) : null;
    b.commitments.forEach((k, i) => {
      const payback = k.kind === "person_payback";
      if (payback !== (personDebtOf(k) !== null) || (payback && k.everyCycle)) {
        problems.push(`commitment.${i}.person`);
      }
    });

    // Goal shares (SAB-68): a savings set-aside of one of the user's live goals, in its currency,
    // never Every cycle; a carried one keeps the goal of the commitment it carries on.
    const goalOf = (k: (typeof b.commitments)[number]) =>
      k.carriedFromId ? (carriedById.get(k.carriedFromId)?.goalId ?? null) : (k.goalId ?? null);
    const myGoals = r.goals.map((g) => ({ ...g, stopped: bool(g.stopped) }));
    b.commitments.forEach((k, i) => {
      const linked = goalOf(k);
      if (linked === null) return;
      if (k.kind !== "savings" || k.everyCycle) problems.push(`commitment.${i}.goal`);
      else if (!k.carriedFromId) {
        const found = myGoals.find((x) => x.id === linked);
        if (!found || found.stopped || found.currency !== (k.currency ?? cur)) {
          problems.push(`commitment.${i}.goal`);
        }
      }
    });

    // Steps 2 and 3: the leftover is worked out here from the ending cycle's rows (spec 6).
    const entries = entriesFrom(r, now);
    const unpaid = unpaidAtEnd(entries.commitments, now.cycle.expectedSalaryOn);
    // Money kept for a coming-up one (SAB-100) moves on with it, at most its new amount;
    // the leftover's carried money brings it into the new cycle (`leftoverOf`).
    const keptOf = (k: (typeof b.commitments)[number]) => {
      const old = k.carriedFromId ? entries.commitments.find((x) => x.id === k.carriedFromId) : undefined;
      return old ? keptCarriedMinor(old, k.plannedMinor) : 0;
    };
    const leftover = leftoverOf(entries, b.close.unpaid);
    const salaryLeftover = salaryLeftoverOf(entries, b.close.unpaid);
    const salaryBrought =
      salaryLeftover === null
        ? null
        : broughtInSalary(b.close, salaryLeftover, salaryCarriedOf(entries, b.close.unpaid));
    const salaryIncome =
      salaryBrought !== null && (salaryBrought.amountMinor !== 0 || salaryBrought.toSavingsMinor !== 0);
    const salaryIdsMissing =
      (salaryIncome && !b.close.salaryLeftoverIncomeId) ||
      (salaryLeftover !== null && !b.close.salaryCloseId);
    if (salaryIdsMissing) problems.push("close.new_id");
    // Parts of the leftover sent to things (SAB-128): a commitment's or pot's amount grows by it this
    // cycle only; a goal takes at most what is still to save after step 2's shares.
    b.commitments.forEach((k, i) => {
      const takes = { ...k, currency: k.currency ?? cur, state: "open" as const, goalId: goalOf(k) };
      if (k.extraMinor > 0 && commitmentRoomMinor(takes, b.expectedSalaryOn) !== null) {
        problems.push(`commitment.${i}.extra`);
      }
    });
    if (new Set(b.goalSends.map((s) => s.goalId)).size !== b.goalSends.length)
      problems.push("goal_send.twice");
    const dropped = new Set(b.close.unpaid.flatMap((u) => (u.choice === "drop" ? [u.id] : [])));
    const goalSends = b.goalSends.map((s, i) => {
      const row = r.goals.find((g) => g.id === s.goalId);
      const saved = goalSavedOf(row ? [row] : []);
      const shares = entries.commitments.filter(
        (k) => k.goalId === s.goalId && k.state === "open" && !dropped.has(k.id),
      );
      const room =
        row && saved
          ? goalRoomMinor(
              { ...saved, targetMinor: row.targetMinor, stopped: bool(row.stopped) },
              shares.reduce((n, k) => n + stillToPayMinor(k), 0),
            )
          : 0;
      if (s.amountMinor > room) problems.push(`goal_send.${i}`);
      return { ...s, currency: row?.currency ?? cur };
    });
    const sentIn = (currency: string) =>
      [
        ...b.commitments.map((k) => ({ currency: k.currency ?? cur, sent: k.extraMinor })),
        ...potRows.map((p) => ({ currency: p.currency, sent: p.extraMinor })),
        ...goalSends.map((s) => ({ currency: s.currency, sent: s.amountMinor })),
      ].reduce((n, s) => (s.currency === currency ? n + s.sent : n), 0);
    const closeCtx = {
      unpaidIds: unpaid.map((k) => k.id),
      leftover,
      salaryLeftoverMinor: salaryLeftover,
      sentMinor: sentIn(cur),
      salarySentMinor: now.currencies.salaryCurrency ? sentIn(now.currencies.salaryCurrency) : 0,
    };
    for (const p of checkCycleClose(b.close, closeCtx)) {
      problems.push(`close.${p}`);
    }
    const unpaidById = new Map(unpaid.map((k) => [k.id, k]));
    // A carried one is a new row, a Paid it with money still to pay a new payment: ids made on the phone.
    const needsId = (u: (typeof b.close.unpaid)[number]) => {
      const k = unpaidById.get(u.id);
      return k !== undefined && (u.choice === "carry" || (u.choice === "paid" && stillToPayMinor(k) > 0));
    };
    if (b.close.unpaid.some((u) => needsId(u) && !u.newId)) problems.push("close.new_id");
    // The salary's place and each Paid it's place (SAB-52): the user's, in use, in the money's currency.
    // A savings set-aside paid is moved to savings: its money stays where it is.
    const paidFrom = (u: (typeof b.close.unpaid)[number]) => {
      const k = unpaidById.get(u.id);
      return k && u.choice === "paid" && !staysInPlaces(k.kind) ? (u.placeId ?? null) : null;
    };
    const placeUses = [
      { placeId: b.placeId, currency: now.settings.salaryCurrency },
      ...b.close.unpaid.map((u) => ({
        placeId: paidFrom(u),
        currency: unpaidById.get(u.id)?.currency ?? cur,
      })),
    ];
    const places = r.places.map((p) => ({ ...p, archived: bool(p.archived) }));
    if (!placeUses.every((u) => !u.placeId || placeUsable(u.placeId, u.currency, places)))
      problems.push("place");
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);

    const haveTemplate = new Map(r.templates.map((t) => [t.id, templateBefore(t)]));

    // One time for every row salary day writes: Undo is allowed while nothing is newer (item 13).
    const ms = Date.now();
    const undo: SalaryDayUndo = {
      templates: [],
      potsMade: potRows.filter((p) => !p.old).map((p) => p.id),
      reopened: [],
      payments: [],
      ...(b.countingRate ? { countingRateId: b.countingRate.id } : {}),
    };
    const keep = (id: string, before: RecurringBefore | null) => {
      if (!undo.templates.some((t) => t.id === id)) undo.templates.push({ id, before });
    };

    const writes: Write[] = [
      [
        INSERT_CYCLE,
        b.cycleId,
        b.receivedOn,
        b.expectedSalaryOn,
        // The counting rate when salary day was confirmed (spec 8): rupee set-asides are reserved at it.
        b.countingRate?.rate ?? now.countingRate ?? null,
        ms,
      ],
      [
        INSERT_INCOME,
        b.incomeId,
        b.cycleId,
        "salary",
        now.settings.salaryCurrency,
        b.salaryMinor,
        0,
        b.receivedOn,
        b.placeId ?? null,
        ms,
      ],
    ];
    if (b.countingRate) {
      // Step 6's rate is the newest counting rate from now on (spec 6, 8).
      writes.push([INSERT_COUNTING_RATE, b.countingRate.id, b.countingRate.rate, ms]);
    }
    for (const k of b.commitments) {
      // A payback or plan payment is never Every cycle (checked above).
      const template = [k.name, k.kind, k.plannedMinor, usualDayOf(k.dueOn), cardOf(k)] as const;
      let recurringId: string | null = null;
      if (k.recurringId && k.everyCycle) {
        recurringId = k.recurringId;
        const before = haveTemplate.get(k.recurringId);
        if (!before) {
          keep(k.recurringId, null);
          writes.push([INSERT_TEMPLATE, k.recurringId, k.currency ?? cur, ...template, ms]);
        } else if (!k.carriedFromId) {
          // The amount and day confirmed today become the last ones (spec 3).
          keep(k.recurringId, before);
          writes.push([UPDATE_TEMPLATE, k.recurringId, ...template, ms]);
        }
      } else if (k.recurringId && haveTemplate.has(k.recurringId)) {
        // "Every cycle" switched off on a filled one: it stops repeating.
        keep(k.recurringId, haveTemplate.get(k.recurringId) ?? null);
        writes.push([DELETE_TEMPLATE, k.recurringId]);
      }
      writes.push([
        INSERT_COMMITMENT,
        k.id,
        b.cycleId,
        recurringId,
        k.name,
        k.kind,
        k.currency ?? cur,
        k.plannedMinor + k.extraMinor,
        k.dueOn,
        k.carriedFromId ?? null,
        prepaymentOf(k),
        cardOf(k),
        planOf(k),
        personDebtOf(k),
        goalOf(k),
        ms,
        keptOf(k),
      ]);
      if (k.carriedFromId) {
        undo.reopened.push({ id: k.carriedFromId, state: "open" });
        writes.push([SET_STATE, k.carriedFromId, "carried", ms]);
      }
    }
    // Removed with "Every cycle" off (SAB-126): it stops repeating. Only the user's own, and only once.
    const kept = new Set(b.commitments.flatMap((k) => (k.recurringId ? [k.recurringId] : [])));
    for (const t of new Set(b.stopRepeating)) {
      const before = haveTemplate.get(t);
      if (!before || kept.has(t)) continue;
      keep(t, before);
      writes.push([DELETE_TEMPLATE, t]);
    }
    // Step 2: last cycle's unpaid commitments. The ended cycle's only writes are these (spec 2).
    for (const u of b.close.unpaid) {
      const k = unpaidById.get(u.id);
      if (!k) continue;
      const rest = stillToPayMinor(k);
      undo.reopened.push({ id: k.id, state: k.state });
      if (u.choice === "paid") {
        if (rest > 0 && u.newId) {
          undo.payments.push(u.newId);
          writes.push([
            INSERT_PAYMENT,
            u.newId,
            k.id,
            k.currency,
            rest,
            paidItOn(k.dueOn, now.cycle.startedOn, b.receivedOn),
            paidFrom(u),
            ms,
          ]);
        }
        writes.push([SET_STATE, k.id, "finished", ms]);
      } else if (u.choice === "drop") {
        writes.push([SET_STATE, k.id, "dropped", ms]);
      } else if (u.newId) {
        // Carried: its still to pay, due as before, so it shows as late (spec 3).
        writes.push(
          [
            INSERT_COMMITMENT,
            u.newId,
            b.cycleId,
            null,
            k.name,
            k.kind,
            k.currency,
            rest,
            k.dueOn,
            k.id,
            k.prepaymentId,
            k.cardId,
            k.planId,
            k.personDebtId,
            k.goalId,
            ms,
            0,
          ],
          [SET_STATE, k.id, "carried", ms],
        );
      }
    }
    // Step 3: the leftover (or what is in hand) to savings and the new cycle, with carried ones' money.
    const brought = broughtIn(b.close, leftover);
    writes.push([
      INSERT_CLOSE,
      b.close.closeId,
      now.cycle.id,
      b.cycleId,
      cur,
      // Kept for Past's "how it ended" (item 21).
      leftover.leftoverMinor,
      brought.correctionMinor,
      brought.toSavingsMinor,
      b.close.overspend,
      // Complete here: step 4's and step 2's entries are in, pots made are known.
      JSON.stringify(undo),
      ms,
    ]);
    if (brought.amountMinor !== 0 || brought.toSavingsMinor !== 0) {
      writes.push([
        INSERT_INCOME,
        b.close.leftoverIncomeId,
        b.cycleId,
        "leftover",
        cur,
        brought.amountMinor,
        brought.toSavingsMinor,
        b.receivedOn,
        null,
        ms,
      ]);
    }
    // Two currencies: the salary currency's leftover to dollar savings and the new cycle (item 16).
    const salaryCur = now.currencies.salaryCurrency;
    if (salaryBrought && salaryCur && b.close.salaryCloseId) {
      writes.push([
        INSERT_CLOSE,
        b.close.salaryCloseId,
        now.cycle.id,
        b.cycleId,
        salaryCur,
        salaryLeftover,
        salaryBrought.correctionMinor,
        salaryBrought.toSavingsMinor,
        b.close.salaryOverspend,
        null,
        ms,
      ]);
    }
    if (salaryBrought && salaryIncome && salaryCur && b.close.salaryLeftoverIncomeId) {
      writes.push([
        INSERT_INCOME,
        b.close.salaryLeftoverIncomeId,
        b.cycleId,
        "leftover",
        salaryCur,
        salaryBrought.amountMinor,
        salaryBrought.toSavingsMinor,
        b.receivedOn,
        null,
        ms,
      ]);
    }
    for (const p of potRows) {
      if (!p.old) writes.push([INSERT_POT, p.id, p.name, p.currency, p.usualAmountMinor, ms]);
      writes.push([INSERT_ALLOCATION, p.allocationId, p.id, b.cycleId, p.amountMinor + p.extraMinor, ms]);
    }
    for (const s of goalSends) {
      writes.push([INSERT_FROM_FREE, s.id, b.cycleId, s.currency, s.amountMinor, b.receivedOn, s.goalId, ms]);
    }
    try {
      await writeBatch(c, writes);
    } catch {
      // An id is already in use (or the salary was entered twice at once).
      return c.json({ error: "conflict" as const }, 409);
    }
    return c.json({ ok: true as const, cycleId: b.cycleId }, 201);
  })
  /**
   * Undo salary day (item 13, spec 2): removes the new cycle and everything in it
   * (cascades: its incomes, commitments, pot amounts, cycle-end choices), pots
   * made that day, the counting rate typed in step 6, puts back the templates it made, changed or deleted, and
   * reopens last cycle's commitments it paid, carried or dropped (Paid it's
   * payments go too). The old cycle is current again, as it was. `cycleId` is
   * the cycle to undo, so a second tap can't undo the salary day before it. What salary day
   * put in savings goes too, so goals that count on it ask first (SAB-138).
   */
  .post("/salary-day/undo", json(z.object({ cycleId: z.uuid(), lower: lowerGoals })), async (c) => {
    const { db, mine, userId } = c.var;
    const now = await current(c);
    if (!now || now.cycle.id !== c.req.valid("json").cycleId) {
      return c.json({ error: "not_found" as const }, 404);
    }
    const undo = await undoRecord(c, now.cycle);
    if (!undo) return c.json({ error: "too_late" as const }, 409);
    const { saved } = await readForWrite<{ saved: SavedRow[] }>(c, {
      saved: [SAVED_THAT_DAY, now.cycle.id, JSON.stringify(undo.payments)],
    });
    const kept = await goalsKept(
      c,
      saved.map((r) => ({
        currency: r.currency,
        amountMinor: -r.savedMinor,
        goal: r.goalId ? { goalId: r.goalId, amountMinor: -r.goalMinor } : null,
      })),
      c.req.valid("json").lower,
    );
    if (kept.refused) return c.json(kept.refused, 409);
    const writes: BatchItem<"sqlite">[] = [...kept.writes];
    for (const id of undo.payments) {
      writes.push(
        db.delete(commitmentPayment).where(and(mine(commitmentPayment), eq(commitmentPayment.id, id))),
      );
    }
    for (const k of undo.reopened) {
      writes.push(
        db
          .update(commitment)
          .set({ state: k.state })
          .where(and(mine(commitment), eq(commitment.id, k.id))),
      );
    }
    for (const t of undo.templates) {
      const row = and(mine(recurringCommitment), eq(recurringCommitment.id, t.id));
      if (!t.before) {
        writes.push(db.delete(recurringCommitment).where(row));
        continue;
      }
      // Stored as JSON: dates come back as text.
      const before = {
        ...t.before,
        userId,
        createdAt: new Date(t.before.createdAt),
        updatedAt: new Date(t.before.updatedAt),
      };
      writes.push(
        db
          .insert(recurringCommitment)
          .values(before)
          .onConflictDoUpdate({
            target: recurringCommitment.id,
            set: before,
            setWhere: eq(recurringCommitment.userId, userId),
          }),
      );
    }
    if (undo.countingRateId) {
      writes.push(
        db.delete(countingRate).where(and(mine(countingRate), eq(countingRate.id, undo.countingRateId))),
      );
    }
    writes.push(db.delete(cycle).where(and(mine(cycle), eq(cycle.id, now.cycle.id))));
    for (const id of undo.potsMade) {
      writes.push(db.delete(pot).where(and(mine(pot), eq(pot.id, id))));
    }
    await db.batch(writes as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    return c.json({ ok: true as const, lowered: kept.lowered });
  })
  /** The salary amount stays editable during the current cycle (item 13, spec 2). */
  .patch("/salary", json(z.object({ salaryMinor: z.number().int() })), async (c) => {
    const { db, mine } = c.var;
    const { salaryMinor } = c.req.valid("json");
    const now = await current(c);
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const problems = checkSalaryAmount(salaryMinor);
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    const done = await db
      .update(income)
      .set({ amountMinor: salaryMinor })
      .where(and(mine(income), eq(income.cycleId, now.cycle.id), eq(income.kind, "salary")))
      .returning({ id: income.id });
    // The first cycle has opening money, not a salary.
    if (!done.length) return c.json({ error: "no_salary" as const }, 404);
    return c.json({ ok: true as const });
  })
  /**
   * The expected salary day, changed later (spec 2): also a late salary's new
   * expected day; the days left are re-counted from it (item 13).
   */
  .patch("/cycle", json(z.object({ expectedSalaryOn: z.string() })), async (c) => {
    const { db, mine } = c.var;
    const { expectedSalaryOn } = c.req.valid("json");
    const now = await current(c);
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const problems = checkExpectedSalaryDay(expectedSalaryOn, now.today);
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    await db
      .update(cycle)
      .set({ expectedSalaryOn })
      .where(and(mine(cycle), eq(cycle.id, now.cycle.id)));
    return c.json({ ok: true as const });
  })
  /**
   * Every cycle page: pause a recurring commitment or switch it back on, or change its name, amount
   * and day (spec 3, 10). Commitments already made from it stay as they are.
   */
  .patch("/recurring-commitments/:id", json(changeRecurring), async (c) => {
    const { db, mine } = c.var;
    const b = c.req.valid("json");
    const row = and(mine(recurringCommitment), eq(recurringCommitment.id, c.req.param("id")));
    const old = await db.query.recurringCommitment.findFirst({ where: row });
    if (!old) return c.json({ error: "not_found" as const }, 404);
    // The switch alone checks nothing else: an old template can always be paused.
    const { active: _, ...fields } = b;
    const problems = Object.keys(fields).length ? checkRecurring({ ...old, ...fields }) : [];
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    await db.update(recurringCommitment).set(b).where(row);
    return c.json({ ok: true as const });
  })
  /** Every cycle page, Undo of Remove (SAB-144): the template again; its commitments still name its id. */
  .post("/recurring-commitments", json(recurringAgain), async (c) => {
    const { db, mine, userId } = c.var;
    const b = c.req.valid("json");
    const now = await current(c);
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    const problems: string[] = checkRecurring(b);
    if (!isUsersCurrency(b.currency, now.currencies)) problems.push("currency");
    // A card bill's card: one of the user's, in its currency; nothing else has one.
    const theCard = b.cardId
      ? await db.query.card.findFirst({
          where: and(mine(card), eq(card.id, b.cardId)),
          columns: { currency: true },
        })
      : undefined;
    if (b.kind === "card_bill" ? theCard?.currency !== b.currency : b.cardId !== null) problems.push("card");
    if (problems.length) return c.json({ error: "invalid" as const, problems }, 400);
    try {
      await db.insert(recurringCommitment).values({ ...b, userId });
    } catch {
      // The id is already in use.
      return c.json({ error: "conflict" as const }, 409);
    }
    return c.json({ ok: true as const }, 201);
  })
  /**
   * Every cycle page, Remove (SAB-144): it stops repeating. This cycle's commitment and past ones stay
   * as they are, and Undo salary day does not bring it back.
   */
  .delete("/recurring-commitments/:id", async (c) => {
    const { db, mine } = c.var;
    const id = c.req.param("id");
    const found = await db.query.recurringCommitment.findFirst({
      where: and(mine(recurringCommitment), eq(recurringCommitment.id, id)),
      columns: { id: true },
    });
    if (!found) return c.json({ error: "not_found" as const }, 404);
    await writeBatch(c, [
      [DELETE_TEMPLATE, id],
      [FORGET_IN_UNDO, id],
    ]);
    return c.json({ ok: true as const });
  });
