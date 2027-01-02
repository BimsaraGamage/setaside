import type { CardPaid, CardSpent } from "./cards";
import type { commitment, cycle, dayChoice, income, recurringCommitment, settings, split } from "./db/schema";
import type { PersonDebtRows } from "./people";
import type { PlanRows } from "./plans";
import type { PrepaymentRow } from "./prepayments";
import type { SavingsRows } from "./savings";
import type { GoalRows } from "./savings-goals";
import type { SignedIn } from "./user-check";

/**
 * Everything Today needs (GET /api/current) read in ONE D1 batch of fixed SQL
 * (ticket SAB-41). Building ~25 Drizzle queries one after another cost ~30 ms CPU
 * a load against the free plan's 10 ms; fixed strings sent in one batch skip the
 * query building, and the rows are mapped by hand in `currentData`.
 *
 * Rules for every statement here:
 * - `?1` is the signed-in user (`c.var.userId`) and every table read is scoped to
 *   it (`user_id = ?1`), the same as `mine()` does for Drizzle queries.
 * - the current cycle is `cur` (newest by start day, then made last) and the one
 *   before it `last`, as subqueries: no lookup first, so one round trip.
 * - D1 caps bound values at 100 a statement: read by subquery, never `in (...ids)`.
 * - Every later read added to Today goes into this same batch (and its row type
 *   into `TodayRows`), not a query of its own. A batch counts each statement
 *   against the 50 queries a request on the free plan; this is 34 (was ~40).
 */
const CUR = `with cur as (select id, created_at from cycle where user_id = ?1 order by started_on desc, created_at desc limit 1)`;
const LAST = `with last as (select id from cycle where user_id = ?1 order by started_on desc, created_at desc limit 1 offset 1)`;
const CUR_ID = `(select id from cur)`;
/** What a payment covers of its commitment: its amount in the same currency, else what it covers. */
const COVERS = `case when cp.currency = k.currency then cp.amount_minor else coalesce(cp.covers_minor, 0) end`;
const COVERED = `sum(${COVERS})`;
const PAYMENTS_OF = (kind: string) =>
  `from commitment_payment cp join commitment k on k.id = cp.commitment_id where cp.user_id = ?1 and k.user_id = ?1 and k.kind = '${kind}'`;

/**
 * Undo salary day (item 13): offered while the current cycle has an undo record and
 * nothing was entered or changed after it was made (the salary amount excepted).
 * Same tables as `undoRecord` in salary-day.ts; a new table there joins here too.
 */
const UNDO_TABLES: [table: string, more?: string][] = [
  ["spend"],
  ["commitment"],
  ["commitment_payment"],
  ["pot"],
  ["pot_allocation"],
  ["day_choice"],
  ["savings_movement"],
  ["prepayment"],
  ["recurring_commitment"],
  ["conversion"],
  ["card"],
  ["instalment_plan"],
  ["plan_extra_payment"],
  ["person_debt"],
  // The salary amount stays editable during the current cycle (spec 2).
  ["income", `(cycle_id <> ${CUR_ID} or kind <> 'salary')`],
];

/**
 * What moves a place's balance (tickets SAB-51 and SAB-52, spec 6), each with its sign and the column
 * added up: money out of it (spends not on a card, commitment payments, money lent, plan extras, dollars
 * changed), money into it (incomes, rupees from a conversion), Move money both ways, and savings
 * movements by their own sign (Put in above zero, a prepayment below). Only rows saved after the balance
 * was last typed count (`created_at` against the check's instant): a typed balance already has the older
 * ones. A later kind of entry with a place joins this list and `PLACE_COLUMNS` in `places.ts`.
 */
const PLACE_MOVED: [sign: "-" | "+", column: string, from: string][] = [
  ["-", "amount_minor", "spend where place_id = p.id and card_id is null"],
  ["-", "amount_minor", "commitment_payment where place_id = p.id"],
  ["-", "amount_minor", "place_move where from_place_id = p.id"],
  ["+", "amount_minor", "place_move where to_place_id = p.id"],
  ["+", "amount_minor", "income where place_id = p.id"],
  ["+", "amount_minor", "savings_movement where place_id = p.id"],
  ["-", "amount_minor", "person_debt where place_id = p.id"],
  ["-", "amount_minor", "plan_extra_payment where place_id = p.id"],
  ["-", "given_minor", "conversion where from_place_id = p.id"],
  ["+", "received_minor", "conversion where to_place_id = p.id"],
];

/** What those entries moved, over the ones that `when` picks by `created_at`. */
const placeMoved = (when: string) =>
  PLACE_MOVED.map(
    ([sign, column, from]) =>
      `${sign} coalesce((select sum(${column}) from ${from} and user_id = ?1 and ${when}), 0)`,
  ).join(" ");

/**
 * The rows of `savingsLines` as fixed SQL (spec 5): Today's batch reads them, and so does
 * a write that checks against today's savings (`SAVINGS_READS` in `savings.ts`, SAB-72).
 */
export const SAVINGS_SQL = {
  savingsMoves: `select m.id, m.kind, m.cycle_id as cycleId, m.currency, m.amount_minor as amountMinor,
      m.moved_on as movedOn, pp.name as name, ip.name as planName, m.goal_id as goalId,
      m.note
    from savings_movement m
      left join prepayment pp on pp.id = m.prepayment_id and pp.user_id = ?1
      left join plan_extra_payment x on x.id = m.id and x.user_id = ?1
      left join instalment_plan ip on ip.id = x.plan_id and ip.user_id = ?1
    where m.user_id = ?1`,
  savingsIncomes: `select id, kind, cycle_id as cycleId, currency, to_savings_minor as toSavingsMinor,
      received_on as receivedOn
    from income where user_id = ?1 and to_savings_minor > 0`,
  savingsSetAsides: `select cp.id, k.cycle_id as cycleId, cp.currency, cp.amount_minor as amountMinor,
      cp.paid_on as "on", k.name, k.kind
    from commitment_payment cp join commitment k on k.id = cp.commitment_id
    where cp.user_id = ?1 and k.user_id = ?1 and k.kind in ('savings', 'savings_payback')
    order by cp.paid_on desc`,
  savingsGains: `select id, cycle_id as cycleId, gain_minor as gainMinor, done_on as doneOn
    from conversion where user_id = ?1 and gain_minor > 0`,
} as const;

const SQL = {
  settings: `select salary_currency as salaryCurrency, spending_currency as spendingCurrency,
      home_time_zone as homeTimeZone, usual_pay_day as usualPayDay, asked_time_zone as askedTimeZone,
      remind_due_soon as remindDueSoon, remind_due_today as remindDueToday,
      remind_running_out as remindRunningOut, remind_salary_late as remindSalaryLate,
      remind_questions as remindQuestions, remind_spend_nudge as remindSpendNudge,
      remind_low_balance as remindLowBalance,
      morning_at as morningAt, nudge_at as nudgeAt, due_soon_days as dueSoonDays,
      banner_dismissed as bannerDismissed
    from settings where user_id = ?1 limit 1`,
  countingRate: `select rate from counting_rate where user_id = ?1 order by set_at desc, id desc limit 1`,
  /** The current cycle and the one before it (its speed is used in the first 3 days, item 8). */
  cycles: `select id, started_on as startedOn, expected_salary_on as expectedSalaryOn, reserve_rate as reserveRate
    from cycle where user_id = ?1 order by started_on desc, created_at desc limit 2`,
  incomes: `${CUR} select id, kind, currency, amount_minor as amountMinor, to_savings_minor as toSavingsMinor,
      received_on as receivedOn, note, place_id as placeId, person_debt_id as personDebtId
    from income where user_id = ?1 and cycle_id = ${CUR_ID}`,
  spends: `${CUR} select id, spent_on as spentOn, spent_at as spentAt, currency, amount_minor as amountMinor, note, pot_id as potId,
      card_id as cardId, one_off as oneOff, place_id as placeId, to_finish as toFinish, split_id as splitId,
      bank_left_minor as bankLeftMinor, bank_left_at as bankLeftAt,
      created_at as createdAt
    from spend where user_id = ?1 and cycle_id = ${CUR_ID} order by spent_on desc, spent_at desc, id desc`,
  // `recurring_id` keeps naming a template that was removed on Every cycle (SAB-144), so its Undo links it
  // again; it repeats only while the template is there.
  commitments: `${CUR} select id, name, kind, currency, planned_minor as plannedMinor, due_on as dueOn, state,
      (select r.id from recurring_commitment r where r.user_id = ?1 and r.id = commitment.recurring_id) as recurringId, carried_from_id as carriedFromId, prepayment_id as prepaymentId,
      card_id as cardId, plan_id as planId, person_debt_id as personDebtId, goal_id as goalId,
      kept_minor as keptMinor
    from commitment where user_id = ?1 and cycle_id = ${CUR_ID} order by due_on, name`,
  payments: `${CUR} select id, commitment_id as commitmentId, amount_minor as amountMinor, currency,
      covers_minor as coversMinor, paid_on as paidOn, place_id as placeId
    from commitment_payment where user_id = ?1
      and commitment_id in (select id from commitment where user_id = ?1 and cycle_id = ${CUR_ID})
    order by paid_on, id`,
  /** Every pot (they last across cycles) with this cycle's amount, if it has one. */
  pots: `${CUR} select p.id, p.name, p.currency, p.usual_amount_minor as usualAmountMinor, p.archived,
      a.amount_minor as amountMinor
    from pot p left join pot_allocation a on a.pot_id = p.id and a.cycle_id = coalesce(${CUR_ID}, '')
    where p.user_id = ?1 order by p.created_at, p.id`,
  dayChoices: `${CUR} select day_on as dayOn, choice from day_choice
    where user_id = ?1 and cycle_id = ${CUR_ID} order by day_on`,
  // Savings (spec 5): the rows of `savingsLines`.
  ...SAVINGS_SQL,
  // Prepayments from savings with their payback so far (item 14).
  prepayments: `select pp.id, pp.name, pp.currency, pp.total_minor as totalMinor, pp.payback_minor as paybackMinor,
      pp.normal_monthly_minor as normalMonthlyMinor, pp.months, m.moved_on as startedOn
    from prepayment pp join savings_movement m on m.prepayment_id = pp.id
    where pp.user_id = ?1 and m.user_id = ?1 order by m.moved_on, pp.id`,
  prepaymentsPaid: `select k.prepayment_id as id, sum(cp.amount_minor) as paidMinor
    ${PAYMENTS_OF("savings_payback")} group by k.prepayment_id`,
  /** The "Every cycle" templates, paused ones too (item 11). */
  recurring: `select id, name, kind, currency, usual_amount_minor as usualAmountMinor, usual_day as usualDay,
      active, card_id as cardId
    from recurring_commitment where user_id = ?1 order by usual_day, name`,
  undo: `${CUR} select exists (select 1 from cycle_close where user_id = ?1 and next_cycle_id = ${CUR_ID}
        and undo is not null and undo <> 'null')
      and not (${UNDO_TABLES.map(
        ([t, more]) =>
          `exists (select 1 from "${t}" where user_id = ?1 and updated_at > (select created_at from cur)${more ? ` and ${more}` : ""})`,
      ).join(" or ")}) as offered`,
  // Last cycle's spends and pot amounts, for its speeds (item 8).
  lastSpends: `${LAST} select spent_on as spentOn, currency, amount_minor as amountMinor, pot_id as potId,
      one_off as oneOff
    from spend where user_id = ?1 and cycle_id = (select id from last)`,
  lastPots: `${LAST} select p.id, p.currency, a.amount_minor as amountMinor
    from pot_allocation a join pot p on p.id = a.pot_id
    where p.user_id = ?1 and a.cycle_id = (select id from last)`,
  /** This cycle's conversions (item 16). */
  conversions: `${CUR} select id, given_minor as givenMinor, received_minor as receivedMinor, rate,
      covered_minor as coveredMinor, gain_minor as gainMinor, done_on as doneOn,
      from_place_id as fromPlaceId, to_place_id as toPlaceId
    from conversion where user_id = ?1 and cycle_id = ${CUR_ID} order by done_on desc, created_at desc`,
  // Cards with what they owed before this cycle (item 18): the rows of `cardLines`.
  cards: `select id, name, currency, archived, limit_minor as limitMinor from card where user_id = ?1 order by created_at, id`,
  cardsSpent: `${CUR} select card_id as cardId, sum(amount_minor) as total,
      max(spent_on || ' ' || created_at) as lastSpend,
      max(bank_left_at || char(9) || created_at || char(9) || bank_left_minor) as lastBankLeft from spend
    where user_id = ?1 and cycle_id <> ${CUR_ID} and card_id is not null group by card_id`,
  cardsPaid: `${CUR} select k.card_id as cardId, ${COVERED} as total,
      max(cp.paid_on || char(9) || ${COVERS}) as lastPaid ${PAYMENTS_OF("card_bill")}
      and k.cycle_id <> ${CUR_ID} and k.card_id is not null
    group by k.card_id`,
  // Instalment plans (item 19): the rows of `planLines`.
  plans: `select id, name, currency, price_minor as priceMinor, payment_count as paymentCount,
      payment_minor as paymentMinor, first_payment_on as firstPaymentOn, card_id as cardId,
      normal_monthly_minor as normalMonthlyMinor, paid_off_on as paidOffOn
    from instalment_plan where user_id = ?1 order by created_at, id`,
  plansPaid: `select k.plan_id as planId, k.state, ${COVERED} as covered ${PAYMENTS_OF("plan_payment")}
    group by k.id`,
  planExtras: `select id, plan_id as planId, cycle_id as cycleId, amount_minor as amountMinor,
      paid_from as paidFrom, pays_off as paysOff, paid_on as paidOn
    from plan_extra_payment where user_id = ?1 order by paid_on, created_at`,
  // People (item 20): the rows of `personDebtLines`.
  debts: `select id, cycle_id as cycleId, person_name as personName, direction, currency,
      amount_minor as amountMinor, made_on as madeOn, settled_on as settledOn, back_by as backBy,
      place_id as placeId, split_id as splitId
    from person_debt where user_id = ?1 order by made_on, created_at, id`,
  debtIncomes: `select id, kind, cycle_id as cycleId, amount_minor as amountMinor,
      to_savings_minor as toSavingsMinor, received_on as receivedOn, person_debt_id as personDebtId,
      kept_for_id as keptForId, kept_minor as keptMinor, place_id as placeId
    from income where user_id = ?1 and person_debt_id is not null order by received_on, created_at`,
  // Split bills (SAB-100), all cycles: what each was for and its total, for "part of" and People.
  splits: `select id, cycle_id as cycleId, what, made_on as madeOn, currency, total_minor as totalMinor
    from split where user_id = ?1 order by made_on, created_at`,
  debtsPaid: `select k.person_debt_id as personDebtId, ${COVERED} as covered ${PAYMENTS_OF("person_payback")}
    group by k.person_debt_id`,
  // Savings goals (SAB-68) and every one of their shares, all cycles, with what its moves cover.
  goals: `select id, name, currency, target_minor as targetMinor, by_on as byOn, start_minor as startMinor, stopped
    from savings_goal where user_id = ?1 order by created_at, id`,
  goalShares: `select k.id, k.goal_id as goalId, k.cycle_id as cycleId, y.started_on as startedOn,
      k.planned_minor as plannedMinor, k.state,
      coalesce((select sum(case when cp.currency = k.currency then cp.amount_minor else coalesce(cp.covers_minor, 0) end)
        from commitment_payment cp where cp.commitment_id = k.id and cp.user_id = ?1), 0) as coveredMinor
    from commitment k join cycle y on y.id = k.cycle_id
    where k.user_id = ?1 and y.user_id = ?1 and k.goal_id is not null
    order by y.started_on desc, k.created_at, k.id`,
  // Each time a goal was lowered to what savings hold (SAB-133).
  goalLowered: `select id, goal_id as goalId, amount_minor as amountMinor, lowered_on as "on"
    from goal_lowered where user_id = ?1 order by lowered_on desc, created_at desc, id`,
  // Places with the balance last typed (ticket SAB-50) and what the entries saved since it was typed
  // moved (SAB-51; money out is below zero), all in one statement. `o` is the balance typed before it:
  // what the app had then is `o` moved by the entries saved between the two (SAB-218).
  places: `select p.id, p.name, p.currency, p.kind, p.archived, p.alert_below_minor as alertBelowMinor,
      k.amount_minor as balanceMinor,
      k.checked_at as checkedAt,
      ${placeMoved("created_at >= k.checked_at")}
        as movedMinor,
      k.amount_minor - (o.amount_minor ${placeMoved("created_at >= o.checked_at and created_at < k.checked_at")})
        as setByMinor
    from place p left join place_check k on k.id = (select id from place_check
      where user_id = ?1 and place_id = p.id order by checked_at desc, id desc limit 1)
      left join place_check o on o.id = (select id from place_check
      where user_id = ?1 and place_id = p.id and (checked_at, id) < (k.checked_at, k.id)
      order by checked_at desc, id desc limit 1)
    where p.user_id = ?1 order by p.sort_order, p.created_at, p.id`,
} as const satisfies Record<keyof TodayRows, string>;

/** D1 gives booleans as 0 and 1. */
export type Bit = 0 | 1;
type Row<T, Bits extends keyof T = never> = Omit<T, Bits> & { [K in Bits]: Bit };
type Settings = typeof settings.$inferSelect;
type Kind<T extends { kind: unknown }> = T["kind"];

/** The rows of each statement, as D1 gives them. */
export interface TodayRows {
  settings: Row<
    Omit<Settings, "id" | "userId" | "salaryCurrency" | "createdAt" | "updatedAt"> & {
      salaryCurrency: string;
    },
    | "remindDueSoon"
    | "remindDueToday"
    | "remindRunningOut"
    | "remindSalaryLate"
    | "remindQuestions"
    | "remindSpendNudge"
    | "remindLowBalance"
    | "bannerDismissed"
  >;
  countingRate: { rate: string };
  cycles: Pick<typeof cycle.$inferSelect, "id" | "startedOn" | "expectedSalaryOn" | "reserveRate">;
  incomes: {
    id: string;
    kind: Kind<typeof income.$inferSelect>;
    currency: string;
    amountMinor: number;
    toSavingsMinor: number;
    receivedOn: string;
    note: string | null;
    placeId: string | null;
    personDebtId: string | null;
  };
  spends: {
    id: string;
    spentOn: string;
    spentAt: string | null;
    currency: string;
    amountMinor: number;
    note: string | null;
    potId: string | null;
    cardId: string | null;
    oneOff: Bit;
    placeId: string | null;
    toFinish: Bit;
    splitId: string | null;
    bankLeftMinor: number | null;
    bankLeftAt: string | null;
    createdAt: number;
  };
  commitments: Omit<typeof commitment.$inferSelect, "userId" | "cycleId" | "createdAt" | "updatedAt">;
  payments: {
    id: string;
    commitmentId: string;
    amountMinor: number;
    currency: string;
    coversMinor: number | null;
    paidOn: string;
    placeId: string | null;
  };
  pots: {
    id: string;
    name: string;
    currency: string;
    usualAmountMinor: number;
    archived: Bit;
    amountMinor: number | null;
  };
  dayChoices: Pick<typeof dayChoice.$inferSelect, "dayOn" | "choice">;
  savingsMoves: SavingsRows["moves"][number];
  savingsIncomes: SavingsRows["incomes"][number];
  savingsSetAsides: SavingsRows["setAsides"][number];
  savingsGains: SavingsRows["gains"][number];
  prepayments: PrepaymentRow;
  prepaymentsPaid: { id: string | null; paidMinor: number };
  recurring: Row<
    Omit<typeof recurringCommitment.$inferSelect, "userId" | "createdAt" | "updatedAt">,
    "active"
  >;
  undo: { offered: Bit };
  lastSpends: {
    spentOn: string;
    currency: string;
    amountMinor: number;
    potId: string | null;
    oneOff: Bit;
  };
  lastPots: { id: string; currency: string; amountMinor: number };
  conversions: {
    id: string;
    givenMinor: number;
    receivedMinor: number;
    rate: string;
    coveredMinor: number;
    gainMinor: number;
    doneOn: string;
    fromPlaceId: string | null;
    toPlaceId: string | null;
  };
  cards: { id: string; name: string; currency: string; archived: Bit; limitMinor: number | null };
  cardsSpent: CardSpent;
  cardsPaid: CardPaid;
  plans: PlanRows["plans"][number];
  plansPaid: PlanRows["paid"][number];
  planExtras: Row<PlanRows["extras"][number], "paysOff">;
  debts: PersonDebtRows["debts"][number];
  debtIncomes: PersonDebtRows["incomes"][number];
  debtsPaid: PersonDebtRows["paid"][number];
  splits: Omit<typeof split.$inferSelect, "userId" | "createdAt" | "updatedAt">;
  goals: Row<GoalRows["goals"][number], "stopped">;
  goalShares: GoalRows["shares"][number];
  goalLowered: GoalRows["lowered"][number];
  places: {
    id: string;
    name: string;
    currency: string;
    kind: "spending" | "kept";
    archived: Bit;
    /** Alert below this balance (SAB-102); null: no alert. */
    alertBelowMinor: number | null;
    balanceMinor: number | null;
    checkedAt: number | null;
    movedMinor: number;
    /** The balance last typed less what the app had then (SAB-218); null: the first one typed, or none. */
    setByMinor: number | null;
  };
}

const NAMES = Object.keys(SQL) as (keyof typeof SQL)[];

/**
 * Who Today is read for: a signed-in request's `c`, or the reminder cron's own
 * (SAB-103: only the D1 binding, no Drizzle set up in a cold isolate).
 */
export interface TodayReader {
  var: { db: Pick<SignedIn["Variables"]["db"], "$client">; userId: string };
}

/** Reads every statement above in one batch: each name's rows. */
export async function readToday(c: TodayReader): Promise<{ [K in keyof TodayRows]: TodayRows[K][] }> {
  const d1 = c.var.db.$client;
  const results = await d1.batch(NAMES.map((n) => d1.prepare(SQL[n]).bind(c.var.userId)));
  return Object.fromEntries(NAMES.map((n, i) => [n, results[i]?.results ?? []])) as {
    [K in keyof TodayRows]: TodayRows[K][];
  };
}

/** A 0/1 column as a boolean, as Drizzle maps it. */
export const bool = (b: Bit | number) => Number(b) === 1;
