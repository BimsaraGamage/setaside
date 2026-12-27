import { type Currencies, isUsersCurrency, type Minor } from "./amount";
import { type Day, daysBetween, isDay } from "./days";
import { type PlaceRef, placeUsable } from "./place";
import { atRate, fromRate, type Rate } from "./rate";

/** `commitment.state` (data-model.md). Only open ones are set aside. */
export type CommitmentState = "open" | "finished" | "carried" | "dropped";

/** One `commitment_payment` row, as the money rules need it. */
export interface PaymentEntry {
  amountMinor: Minor;
  currency: string;
  paidOn: Day;
  /**
   * Paid in the other currency (spec 8): how much of the commitment it covers, in
   * the commitment's currency, worked out when saved (`paymentCovers`). Left out
   * for a payment in the commitment's own currency: it covers its amount.
   */
  coversMinor?: Minor | null;
}

/** One `commitment` row with its payments, as the money rules need it. */
export interface CommitmentEntry {
  dueOn: Day;
  currency: string;
  plannedMinor: Minor;
  state: CommitmentState;
  /** Payments so far (parts allowed); none means unpaid. */
  payments?: PaymentEntry[];
  /** `commitment.kind`; a card bill's money is held, not set aside (spec 9). None: a bill. */
  kind?: string;
  /**
   * Money kept for it ahead of its cycle (SAB-100): money back on a split, kept for
   * the payback it is owed on. A coming-up one sets this much aside now.
   */
  keptMinor?: Minor;
  /** A payback to a person: the person entry it pays back. */
  personDebtId?: string | null;
}

/** A card bill (spec 9): its card spends already came out of free money. */
const held = (c: CommitmentEntry) => c.kind === "card_bill";

/**
 * Due on or before the expected salary day: belongs to this cycle and is set aside.
 * Due after it: belongs to the next cycle, shown as coming up only (spec 3).
 */
export function inThisCycle(dueOn: Day, expectedSalaryOn: Day): boolean {
  return dueOn <= expectedSalaryOn;
}

function isSetAside(c: CommitmentEntry, expectedSalaryOn: Day): boolean {
  return c.state === "open" && inThisCycle(c.dueOn, expectedSalaryOn);
}

/** What has been paid on a commitment so far, in one currency (spec 3). */
export function paidMinor(c: Pick<CommitmentEntry, "payments">, currency: string): Minor {
  let total = 0;
  for (const p of c.payments ?? []) if (p.currency === currency) total += p.amountMinor;
  return total;
}

/**
 * How much of a commitment its payments cover, in its own currency (spec 3, 8):
 * payments in its currency at their amount, payments in the other currency at
 * what they covered when saved.
 */
export function coveredMinor(c: Pick<CommitmentEntry, "payments" | "currency">): Minor {
  let total = 0;
  for (const p of c.payments ?? []) total += p.currency === c.currency ? p.amountMinor : (p.coversMinor ?? 0);
  return total;
}

/** "Still to pay": planned less what the payments cover, never below zero (spec 3). */
export function stillToPayMinor(c: CommitmentEntry): Minor {
  return Math.max(0, c.plannedMinor - coveredMinor(c));
}

/**
 * Money kept for a commitment that is still held (SAB-100): what was kept, at most
 * its amount, less what its payments cover (they use the kept money first).
 */
export function keptLeftMinor(c: CommitmentEntry): Minor {
  return Math.max(0, Math.min(c.keptMinor ?? 0, c.plannedMinor) - coveredMinor(c));
}

/** How much more can be kept for a commitment (SAB-100): still to pay less what is kept. */
export function keepRoomMinor(c: CommitmentEntry): Minor {
  return Math.max(0, stillToPayMinor(c) - keptLeftMinor(c));
}

/**
 * What a payment covers of a commitment in its own currency (spec 8, paid in the
 * other currency): the same amount in the same currency; otherwise counted at the
 * counting rate, rounded down; nothing without a rate.
 */
export function paymentCovers(
  amountMinor: Minor,
  payCurrency: string,
  commitmentCurrency: string,
  rates: { spendingCurrency: string; countingRate: Rate | null | undefined },
): Minor {
  if (payCurrency === commitmentCurrency) return amountMinor;
  if (!rates.countingRate) return 0;
  // A rate is spending-currency units for one salary-currency unit.
  return payCurrency === rates.spendingCurrency
    ? fromRate(amountMinor, rates.countingRate, payCurrency, commitmentCurrency)
    : atRate(amountMinor, rates.countingRate, payCurrency, commitmentCurrency);
}

/**
 * Money still set aside for this cycle's open commitments, in one currency
 * (spec 1, 3): what is still to pay on each. It is Next up's total. A coming-up
 * one sets aside only the money kept for it (SAB-100).
 */
export function setAsideMinor(list: CommitmentEntry[], expectedSalaryOn: Day, currency: string): Minor {
  let total = 0;
  for (const c of list) {
    if (c.currency !== currency || held(c) || c.state !== "open") continue;
    total += isSetAside(c, expectedSalaryOn) ? stillToPayMinor(c) : keptLeftMinor(c);
  }
  return total;
}

/**
 * What commitments take out of free money, in one currency (spec 3): every payment
 * made, plus what is still set aside. So paying as planned changes nothing, paying
 * more lowers free money by the gap at once, and marking one finished after paying
 * less gives the rest back. Card bills take nothing: their card spends did (spec 9).
 */
export function commitmentsOutMinor(list: CommitmentEntry[], expectedSalaryOn: Day, currency: string): Minor {
  let total = setAsideMinor(list, expectedSalaryOn, currency);
  for (const c of list) if (!held(c)) total += paidMinor(c, currency);
  return total;
}

export interface NextUpItem<C> {
  commitment: C;
  /** Days from today to the due day; below zero when late. */
  inDays: number;
}

export interface NextUp<C> {
  /** Open commitments of this cycle by due day (late ones first), then name. */
  items: NextUpItem<C>[];
  /** What is still to pay on `items`, in the spending currency: the money still set aside. */
  totalMinor: Minor;
  /** Days from today to "Salary expected". */
  salaryInDays: number;
  /** Open commitments due after the expected salary day: next cycle's, outside the total. */
  comingUp: NextUpItem<C>[];
}

/** Today's "Next up · already set aside" list (spec 10); `currency` is the spending currency. */
export function nextUp<C extends CommitmentEntry & { name: string }>(
  list: C[],
  today: Day,
  expectedSalaryOn: Day,
  currency: string,
): NextUp<C> {
  const open = list
    .filter((c) => c.state === "open")
    .sort((a, b) => (a.dueOn === b.dueOn ? a.name.localeCompare(b.name) : a.dueOn < b.dueOn ? -1 : 1))
    .map((commitment) => ({ commitment, inDays: daysBetween(today, commitment.dueOn) }));
  const items = open.filter((i) => inThisCycle(i.commitment.dueOn, expectedSalaryOn));
  return {
    items,
    totalMinor: setAsideMinor(list, expectedSalaryOn, currency),
    salaryInDays: daysBetween(today, expectedSalaryOn),
    comingUp: open.filter((i) => !inThisCycle(i.commitment.dueOn, expectedSalaryOn)),
  };
}

export interface CommitmentInput {
  name: string;
  plannedMinor: number;
  dueOn: string;
  currency: string;
}

export interface CommitmentContext extends Currencies {
  cycleStartedOn: Day;
}

export type CommitmentProblem = "name" | "amount" | "due_on" | "currency";

export const NAME_MAX = 80;

/** Checks a new or changed commitment (spec 3). The phone shows the problems; the server refuses them. */
export function checkCommitment(input: CommitmentInput, ctx: CommitmentContext): CommitmentProblem[] {
  const out: CommitmentProblem[] = [];
  const name = input.name.trim();
  if (!name || name.length > NAME_MAX) out.push("name");
  if (!Number.isSafeInteger(input.plannedMinor) || input.plannedMinor <= 0) out.push("amount");
  if (!isDay(input.dueOn) || input.dueOn < ctx.cycleStartedOn) out.push("due_on");
  // Either of the user's currencies (spec 8).
  if (!isUsersCurrency(input.currency, ctx)) out.push("currency");
  return out;
}

export interface PaymentInput {
  amountMinor: number;
  paidOn: string;
  currency: string;
  /** The place the money came out of (spec 6); none moves no place. */
  placeId?: string | null;
}

export interface PaymentContext {
  today: Day;
  /** Payments are dated within the current cycle, up to today (spec 2, 3). */
  cycleStartedOn: Day;
  /** The commitment's currency. */
  currency: string;
  /**
   * The other currency it may be paid in (spec 8); none for a one-currency user or
   * a savings set-aside or payback, which move money within one savings total.
   */
  otherCurrency?: string | null;
  /** The user's places; a payment comes out of one in use, in the currency paid in (spec 6). */
  places?: PlaceRef[];
  /** A changed payment may stay in the stopped place it already has. */
  keepPlaceId?: string | null;
  /** A savings set-aside or payback moved to savings leaves no place: it takes none. */
  noPlace?: boolean;
}

/** A savings set-aside or payback is moved to savings, not paid out: its money stays where it is (spec 5, 6). */
export const staysInPlaces = (kind: string) => kind === "savings" || kind === "savings_payback";

export type PaymentProblem = "amount" | "paid_on" | "currency" | "place";

/** Checks a new or changed payment (spec 3). Paid more or less than planned is fine. */
export function checkPayment(input: PaymentInput, ctx: PaymentContext): PaymentProblem[] {
  const out: PaymentProblem[] = [];
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) out.push("amount");
  if (!isDay(input.paidOn) || input.paidOn < ctx.cycleStartedOn || input.paidOn > ctx.today) {
    out.push("paid_on");
  }
  if (input.currency !== ctx.currency && input.currency !== ctx.otherCurrency) out.push("currency");
  if (input.placeId != null) {
    if (ctx.noPlace || !placeUsable(input.placeId, input.currency, ctx.places, ctx.keepPlaceId)) {
      out.push("place");
    }
  }
  return out;
}

/** One payment with the commitment it is on. */
export interface PaymentMade<C extends CommitmentEntry> {
  commitment: C;
  payment: NonNullable<C["payments"]>[number];
  /** Its commitment is still open: part of it is paid. */
  part: boolean;
}

/**
 * Payments made to someone (spec 10), on one day or all, newest day first: bills, card bills, plan payments
 * and paybacks to a person. A move to savings is paid to no one, so it is left out. Only for showing them:
 * no money rule reads this, a payment from set-aside money is not a spend.
 */
export function paymentsMade<C extends CommitmentEntry>(list: C[], on?: Day): PaymentMade<C>[] {
  return list
    .filter((c) => !staysInPlaces(c.kind ?? "bill"))
    .flatMap((c) =>
      (c.payments ?? [])
        .filter((p) => on === undefined || p.paidOn === on)
        .map((payment) => ({ commitment: c, payment, part: c.state !== "finished" })),
    )
    .sort((a, b) => b.payment.paidOn.localeCompare(a.payment.paidOn));
}

/** What payments come to as paid, each currency on its own, `first` before the others. */
export function paidTotals(
  made: { payment: PaymentEntry }[],
  first: string,
): { currency: string; minor: Minor }[] {
  const totals = new Map<string, Minor>();
  for (const { payment: p } of made) totals.set(p.currency, (totals.get(p.currency) ?? 0) + p.amountMinor);
  return [...totals]
    .map(([currency, minor]) => ({ currency, minor }))
    .sort((a, b) => Number(b.currency === first) - Number(a.currency === first));
}
