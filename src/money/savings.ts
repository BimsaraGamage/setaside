import { type Currencies, isUsersCurrency, type Minor } from "./amount";
import { type Day, isDay } from "./days";
import { atRate, type Rate } from "./rate";

/**
 * One movement into or out of savings, as the money rules need it: `amountMinor`
 * is above zero when money went in, below zero when it came out (spec 5).
 * Movements come from savings set-asides moved, extra income sent to savings,
 * Put in and Take out; later items add saved leftover, rate gains and prepayments.
 */
export interface SavingsMove {
  currency: string;
  amountMinor: Minor;
}

/** The savings total in one currency (spec 5): everything that went in less what came out. */
export function savingsTotal(moves: SavingsMove[], currency: string): Minor {
  let total = 0;
  for (const m of moves) if (m.currency === currency) total += m.amountMinor;
  return total;
}

/** Money taken out of savings into free money in the current cycle (spec 5). */
export interface TakeOutEntry {
  currency: string;
  /** Above zero: what came out of savings. */
  amountMinor: Minor;
  /** Counts in free money from this day on (spec 7: not money left over on the days before). */
  movedOn: Day;
}

/**
 * Kinds of Add income (spec 5): extra income and loan money received as cash
 * (item 19); money borrowed from a person and money paid back to me (item 20),
 * which are saved with their person entry (`/api/people`).
 */
export const ADD_INCOME_KINDS = ["extra", "loan", "borrowed", "paid_back"] as const;

export interface IncomeInput {
  kind: string;
  currency: string;
  amountMinor: number;
  toSavingsMinor: number;
  /** Who or what it came from (SAB-90), e.g. "Harsha, drinks night"; optional. */
  note?: string | null;
}

/** The longest income note (SAB-90). */
export const INCOME_NOTE_MAX = 80;

/**
 * The note of money the places hold past what the app counts, counted by the user
 * as extra income (SAB-129) because its own entry is missing.
 */
export const NOT_ENTERED_NOTE = "Money not entered";

/** This cycle's counted money not entered in one currency: an income entered later may be that money. */
export function notEnteredIncomes<
  I extends {
    kind: string;
    currency: string;
    toSavingsMinor: number;
    note?: string | null;
    placeId?: string | null;
  },
>(incomes: I[], currency: string): I[] {
  return incomes.filter(
    (i) =>
      i.kind === "extra" &&
      i.currency === currency &&
      i.note === NOT_ENTERED_NOTE &&
      i.toSavingsMinor === 0 &&
      !i.placeId,
  );
}

/**
 * An income entered later that is money counted already (SAB-129) takes that much
 * out of the counted money, so nothing counts twice: what each counted one it
 * touches is left with (zero: it goes).
 */
export function takeFromCounted<I extends { amountMinor: number }>(
  counted: I[],
  amountMinor: number,
): { income: I; leftMinor: number }[] {
  const out: { income: I; leftMinor: number }[] = [];
  let left = amountMinor;
  for (const i of counted) {
    if (left <= 0) break;
    const take = Math.min(left, i.amountMinor);
    out.push({ income: i, leftMinor: i.amountMinor - take });
    left -= take;
  }
  return out;
}

export type IncomeProblem = "kind" | "currency" | "amount" | "to_savings" | "note";

/** Checks Add income (spec 5): the split is to savings, the rest to free money. */
export function checkIncome(input: IncomeInput, ctx: Currencies): IncomeProblem[] {
  const out: IncomeProblem[] = [];
  if (!(ADD_INCOME_KINDS as readonly string[]).includes(input.kind)) out.push("kind");
  // Either of the user's currencies (spec 8).
  if (!isUsersCurrency(input.currency, ctx)) out.push("currency");
  const amountOk = Number.isSafeInteger(input.amountMinor) && input.amountMinor > 0;
  if (!amountOk) out.push("amount");
  if (
    !Number.isSafeInteger(input.toSavingsMinor) ||
    input.toSavingsMinor < 0 ||
    (amountOk && input.toSavingsMinor > input.amountMinor)
  ) {
    out.push("to_savings");
  }
  if (input.note != null && input.note.length > INCOME_NOTE_MAX) out.push("note");
  return out;
}

/** The kinds an income can be edited between (SAB-112): no person, loan or payback links to keep. */
export const EDITABLE_INCOME_KINDS = ["extra", "loan"] as const;

export type IncomeChangeProblem = IncomeProblem | "savings_spent";

/**
 * Edit an income in place (SAB-112): extra income and loan money only, checked like a new one.
 * `savedMinor` is the savings total in the old income's currency now; the part it sent there
 * may only drop by what is still saved (savings never go below zero).
 */
export function checkIncomeChange(
  old: IncomeInput,
  next: IncomeInput,
  savedMinor: Minor,
  ctx: Currencies,
): IncomeChangeProblem[] {
  const editable = (k: string) => (EDITABLE_INCOME_KINDS as readonly string[]).includes(k);
  const out: IncomeChangeProblem[] = checkIncome(next, ctx);
  if ((!editable(old.kind) || !editable(next.kind)) && !out.includes("kind")) out.push("kind");
  const stillHere = next.currency === old.currency ? next.toSavingsMinor : 0;
  if (savedMinor - old.toSavingsMinor + stillHere < 0) out.push("savings_spent");
  return out;
}

/**
 * The day an income is saved on (SAB-90): today, or its own earlier day when an Undo of a
 * delete puts it back; never before this cycle started, never after today.
 */
export function checkIncomeDay(on: string, cycle: { startedOn: Day; today: Day }): boolean {
  return isDay(on) && on >= cycle.startedOn && on <= cycle.today;
}

export interface SavingsMoveInput {
  kind: "put_in" | "take_out";
  currency: string;
  amountMinor: number;
  /** The savings total in that currency now. */
  totalMinor: Minor;
}

export type SavingsMoveProblem = "currency" | "amount" | "too_much";

/** Checks Put in and Take out (spec 5). Take out can't go past what is saved. */
export function checkSavingsMove(input: SavingsMoveInput, ctx: Currencies): SavingsMoveProblem[] {
  const out: SavingsMoveProblem[] = [];
  // Either of the user's currencies (spec 8).
  if (!isUsersCurrency(input.currency, ctx)) out.push("currency");
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) out.push("amount");
  else if (input.kind === "take_out" && input.amountMinor > input.totalMinor) out.push("too_much");
  return out;
}

/**
 * The combined savings total (spec 5, 8): the spending currency's total plus the
 * salary currency's at the counting rate, rounded down; just the one total with
 * one currency, and the spending currency's alone without a rate.
 */
export function combinedSavingsMinor(
  moves: SavingsMove[],
  ctx: Currencies & { countingRate?: Rate | null },
): Minor {
  const own = savingsTotal(moves, ctx.spendingCurrency);
  const other = ctx.salaryCurrency;
  if (!other || other === ctx.spendingCurrency || !ctx.countingRate) return own;
  return own + atRate(savingsTotal(moves, other), ctx.countingRate, other, ctx.spendingCurrency);
}
