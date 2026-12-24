import { type Currencies, isUsersCurrency, type Minor } from "./amount";
import { type CommitmentEntry, inThisCycle, keepRoomMinor, NAME_MAX } from "./commitment";
import { type Day, isDay } from "./days";

/** `person_debt.direction` (spec 9): money lent to a person, or borrowed from one. */
export type DebtDirection = "lent" | "borrowed";

/**
 * Money lent to or borrowed from a person (spec 9), in its own currency.
 * Lent: free money fell when it was lent; what came back is `paid_back` income.
 * Borrowed: it came in as `borrowed` income; it is paid back by `person_payback`
 * commitments with dates the user sets.
 */
export interface PersonDebtEntry {
  id: string;
  personName: string;
  direction: DebtDirection;
  currency: string;
  amountMinor: Minor;
  /** The day it was lent or borrowed. */
  madeOn: Day;
  /** Settled on this day: closed, whatever is still owed. */
  settledOn: Day | null;
  /** Lent: when it should be back (SAB-91); null for no date. Late after it, a reminder says so. */
  backBy: Day | null;
  /**
   * Back so far, all cycles. Lent: Got it back (`paid_back` incomes). Borrowed:
   * what payments on its paybacks cover, in its currency.
   */
  backMinor: Minor;
}

export interface DebtProgress {
  /** Still owed: the amount less what is back, never below zero. */
  owedMinor: Minor;
  /** Settled, or nothing is owed any more: listed under Settled. */
  closed: boolean;
}

/** Who owes what on one entry (spec 9). An entry with nothing owed closes by itself. */
export function debtProgress(
  d: Pick<PersonDebtEntry, "amountMinor" | "backMinor" | "settledOn">,
): DebtProgress {
  const owedMinor = Math.max(0, d.amountMinor - d.backMinor);
  return { owedMinor, closed: d.settledOn !== null || owedMinor === 0 };
}

/** The usual name of a payback commitment: "Pay back Nimal". */
export function paybackName(personName: string): string {
  return `Pay back ${personName.trim()}`.slice(0, NAME_MAX);
}

/** The longest person name; room is left for "Pay back " in the payback's name. */
export const PERSON_NAME_MAX = 60;

export interface PersonDebtInput {
  personName: string;
  direction: string;
  currency: string;
  amountMinor: number;
  /** Borrowed: the part sent to savings; the rest is free money (like extra income). */
  toSavingsMinor?: number;
  /** Borrowed: the payback commitment, when a date is given. */
  payback?: { plannedMinor: number; dueOn: string } | null;
  /** Lent: when it should be back (SAB-91); none for no date. */
  backBy?: string | null;
}

export type PersonDebtProblem =
  "name" | "direction" | "currency" | "amount" | "to_savings" | "payback_amount" | "payback_on" | "back_by";

const whole = (n: number) => Number.isSafeInteger(n) && n > 0;

/**
 * Checks I lent money and I borrowed (spec 9). Either of the user's currencies.
 * Lent money comes out of free money, so it has no split and no payback. Borrowed
 * money is split like extra income; its payback is due in this cycle or later and
 * is at most what was borrowed. Only lent money has a back-by date (SAB-91).
 */
export function checkPersonDebt(
  input: PersonDebtInput,
  ctx: Currencies & { cycleStartedOn: Day },
): PersonDebtProblem[] {
  const out: PersonDebtProblem[] = [];
  const name = input.personName.trim();
  if (!name || name.length > PERSON_NAME_MAX) out.push("name");
  const lent = input.direction === "lent";
  if (!lent && input.direction !== "borrowed") out.push("direction");
  if (!isUsersCurrency(input.currency, ctx)) out.push("currency");
  const amountOk = whole(input.amountMinor);
  if (!amountOk) out.push("amount");
  const toSavings = input.toSavingsMinor ?? 0;
  if (
    !Number.isSafeInteger(toSavings) ||
    toSavings < 0 ||
    (lent && toSavings > 0) ||
    (amountOk && toSavings > input.amountMinor)
  ) {
    out.push("to_savings");
  }
  const p = input.payback;
  if (p) {
    if (lent || !whole(p.plannedMinor) || (amountOk && p.plannedMinor > input.amountMinor)) {
      out.push("payback_amount");
    }
    if (lent || !isDay(p.dueOn) || p.dueOn < ctx.cycleStartedOn) out.push("payback_on");
  }
  const by = input.backBy;
  if (by != null && (!lent || !isDay(by) || by < ctx.cycleStartedOn)) out.push("back_by");
  return out;
}

export interface PersonChangeInput {
  personName: string;
  amountMinor: number;
  /** The day it was lent or borrowed. */
  madeOn: string;
  /** Lent: when it should be back; null for no date. */
  backBy: string | null;
}

export type PersonChangeProblem = "name" | "amount" | "too_low" | "to_savings" | "made_on" | "back_by";

/**
 * Checks a fix to a person entry in place (SAB-122): its name, amount, day and
 * back-by date; the direction and currency stay. Free money and places move by
 * the difference only, as they are worked out from the records. The amount can't
 * go below what is back (lent: Got it back; borrowed: what payments cover) plus,
 * borrowed, what its open paybacks still set aside, and a borrowed entry's part
 * sent to savings stays at most the amount. Its day is in this cycle, not after today.
 */
export function checkPersonChange(
  input: PersonChangeInput,
  d: Pick<PersonDebtEntry, "direction" | "backMinor">,
  ctx: { cycleStartedOn: Day; today: Day; setAsideMinor?: Minor; toSavingsMinor?: Minor },
): PersonChangeProblem[] {
  const out: PersonChangeProblem[] = [];
  const name = input.personName.trim();
  if (!name || name.length > PERSON_NAME_MAX) out.push("name");
  if (!whole(input.amountMinor)) out.push("amount");
  else {
    const floor = d.backMinor + (d.direction === "borrowed" ? (ctx.setAsideMinor ?? 0) : 0);
    if (input.amountMinor < floor) out.push("too_low");
    if (d.direction === "borrowed" && (ctx.toSavingsMinor ?? 0) > input.amountMinor) out.push("to_savings");
  }
  if (!isDay(input.madeOn) || input.madeOn < ctx.cycleStartedOn || input.madeOn > ctx.today) {
    out.push("made_on");
  }
  const by = input.backBy;
  if (by != null && (d.direction !== "lent" || !isDay(by) || by < ctx.cycleStartedOn)) out.push("back_by");
  return out;
}

export interface GotBackInput {
  amountMinor: number;
  toSavingsMinor: number;
  /** The part kept for a payback that is coming up (SAB-100); none keeps nothing. */
  keepMinor?: number;
}

export type GotBackProblem = "entry" | "amount" | "too_much" | "to_savings" | "keep";

/**
 * Checks Got it back (spec 9): only on money lent and not closed, at most what is
 * still owed, split between savings and free money like extra income. Some of
 * what is not sent to savings may be kept for a payback (SAB-100), at most that
 * payback's room (`keepRoomMinor`).
 */
export function checkGotBack(
  input: GotBackInput,
  d: Pick<PersonDebtEntry, "direction" | "amountMinor" | "backMinor" | "settledOn">,
  keepRoom = 0,
): GotBackProblem[] {
  const out: GotBackProblem[] = [];
  const g = debtProgress(d);
  if (d.direction !== "lent" || g.closed) out.push("entry");
  const amountOk = whole(input.amountMinor);
  if (!amountOk) out.push("amount");
  else if (input.amountMinor > g.owedMinor) out.push("too_much");
  if (
    !Number.isSafeInteger(input.toSavingsMinor) ||
    input.toSavingsMinor < 0 ||
    (amountOk && input.toSavingsMinor > input.amountMinor)
  ) {
    out.push("to_savings");
  }
  const keep = input.keepMinor ?? 0;
  if (
    !Number.isSafeInteger(keep) ||
    keep < 0 ||
    keep > keepRoom ||
    (amountOk && keep > 0 && keep > input.amountMinor - Math.max(0, input.toSavingsMinor))
  ) {
    out.push("keep");
  }
  return out;
}

/**
 * Checks a fix to one Got it back in place (SAB-122): the same rules as adding it,
 * as if this row were not there yet. Its day stays, and the part it kept for a
 * payback stays (it must still fit in what is not sent to savings).
 */
export function checkGotBackChange(
  input: Omit<GotBackInput, "keepMinor">,
  d: Pick<PersonDebtEntry, "direction" | "amountMinor" | "backMinor" | "settledOn">,
  old: { amountMinor: number; keptMinor: number },
): GotBackProblem[] {
  const without = { ...d, backMinor: d.backMinor - old.amountMinor };
  return checkGotBack({ ...input, keepMinor: old.keptMinor }, without, old.keptMinor);
}

/** An open payback money back can be kept for (SAB-100). */
export interface KeepTarget<C> {
  id: string;
  name: string;
  /** How much more can be kept for it. */
  roomMinor: Minor;
  /** A payback of the same split as the money back: kept for it by default. */
  ofSplit: boolean;
  commitment: C;
}

/**
 * Where money back can be kept (SAB-100): this cycle's open paybacks due after
 * the expected salary day (ones due by it are set aside whole already) with room
 * left. The split's own paybacks first (by due day), then the rest.
 */
export function keepTargets<
  C extends CommitmentEntry & { id: string; name: string; splitId?: string | null },
>(paybacks: C[], expectedSalaryOn: Day, splitId: string | null): KeepTarget<C>[] {
  const out = paybacks
    .filter(
      (c) =>
        c.kind === "person_payback" &&
        c.state === "open" &&
        !inThisCycle(c.dueOn, expectedSalaryOn) &&
        keepRoomMinor(c) > 0,
    )
    .map((c) => ({
      id: c.id,
      name: c.name,
      roomMinor: keepRoomMinor(c),
      ofSplit: splitId !== null && c.splitId === splitId,
      commitment: c,
    }));
  return out.sort((a, b) =>
    a.ofSplit !== b.ofSplit
      ? a.ofSplit
        ? -1
        : 1
      : a.commitment.dueOn === b.commitment.dueOn
        ? 0
        : a.commitment.dueOn < b.commitment.dueOn
          ? -1
          : 1,
  );
}

export interface PaybackInput {
  plannedMinor: number;
  dueOn: string;
}

export type PaybackProblem = "entry" | "amount" | "too_much" | "due_on";

/**
 * What a new payback is filled with (spec 9): still owed less what open paybacks
 * already set aside, never below zero.
 */
export function paybackFillMinor(owedMinor: Minor, setAsideMinor: Minor): Minor {
  return Math.max(0, owedMinor - setAsideMinor);
}

/**
 * Checks a payback added on a borrowed entry (spec 9): not closed, due in this
 * cycle or later, at most what is owed past the open paybacks.
 */
export function checkPayback(
  input: PaybackInput,
  d: Pick<PersonDebtEntry, "direction" | "amountMinor" | "backMinor" | "settledOn">,
  ctx: { cycleStartedOn: Day; setAsideMinor: Minor },
): PaybackProblem[] {
  const out: PaybackProblem[] = [];
  const g = debtProgress(d);
  if (d.direction !== "borrowed" || g.closed) out.push("entry");
  if (!whole(input.plannedMinor)) out.push("amount");
  else if (input.plannedMinor > paybackFillMinor(g.owedMinor, ctx.setAsideMinor)) out.push("too_much");
  if (!isDay(input.dueOn) || input.dueOn < ctx.cycleStartedOn) out.push("due_on");
  return out;
}

/** What is owed one way, in one currency: never netted, currencies never added together. */
export interface OwedTotal {
  direction: DebtDirection;
  currency: string;
  owedMinor: Minor;
}

/** One person on People (SAB-149): every entry under the same name. */
export interface PersonGroup<D> {
  name: string;
  /** Still open, oldest first. */
  open: D[];
  /** Paid back or settled, oldest first. */
  finished: D[];
  /** Still owed on the open ones: owed to the user first, then what the user owes. */
  totals: OwedTotal[];
}

type NamedDebt = Pick<
  PersonDebtEntry,
  "personName" | "direction" | "currency" | "amountMinor" | "backMinor" | "settledOn"
>;

/**
 * What is still owed on these entries, one line for each way and currency
 * (SAB-149). Money lent and money borrowed stay apart, as free money keeps them.
 */
export function owedTotals(
  entries: Pick<PersonDebtEntry, "direction" | "currency" | "amountMinor" | "backMinor" | "settledOn">[],
): OwedTotal[] {
  const out: OwedTotal[] = [];
  for (const d of entries) {
    const g = debtProgress(d);
    if (g.closed) continue;
    const t = out.find((x) => x.direction === d.direction && x.currency === d.currency);
    if (t) t.owedMinor += g.owedMinor;
    else out.push({ direction: d.direction, currency: d.currency, owedMinor: g.owedMinor });
  }
  return [...out.filter((t) => t.direction === "lent"), ...out.filter((t) => t.direction === "borrowed")];
}

/**
 * One row per person (SAB-149): entries with exactly the same name, in the order
 * given (oldest first). People with something open come first, by their first
 * open entry; the ones with everything finished after them.
 */
export function byPerson<D extends NamedDebt>(entries: D[]): PersonGroup<D>[] {
  const names = [
    ...new Set([...entries.filter((d) => !debtProgress(d).closed), ...entries].map((d) => d.personName)),
  ];
  return names.map((name) => {
    const own = entries.filter((d) => d.personName === name);
    const open = own.filter((d) => !debtProgress(d).closed);
    return { name, open, finished: own.filter((d) => debtProgress(d).closed), totals: owedTotals(open) };
  });
}

const words = (name: string) => name.toLocaleLowerCase("en").split(/\s+/).filter(Boolean);

/**
 * Two names that may be one person (SAB-149): the same but for capitals and
 * spaces, or the same first word with the rest cut short ("dilini p" and
 * "Dilini Perera", "Dilan" and "dilan k"). Two different last names never match.
 */
export function namesLookAlike(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length) as [string[], string[]];
  if (!short.length || short[0] !== long[0]) return false;
  return short.every((w, i) => {
    const other = long[i] as string;
    return other.startsWith(w) || w.startsWith(other);
  });
}

/** Two people that may be one: `keep` is the name that stays, `other` the one asked about. */
export interface SamePersonAsk<D> {
  keep: PersonGroup<D>;
  other: PersonGroup<D>;
}

/** A No to "is this the same person?": an entry of each of the two, whichever way round. */
export type NotSame = readonly [string, string];

const capitals = (name: string) => (name === name.toLocaleLowerCase("en") ? 0 : 1);

/**
 * Which people to ask "is this the same person?" about (SAB-149): names that look
 * alike, at least one with something open, never a pair already answered No.
 * Each person is in one question at a time. The name with more entries stays; the
 * same number: the one written with capitals, then the one used first.
 */
export function samePersonAsks<D extends { id: string }>(
  groups: PersonGroup<D>[],
  saidNo: readonly NotSame[] = [],
): SamePersonAsk<D>[] {
  const out: SamePersonAsk<D>[] = [];
  const asked = new Set<string>();
  const size = (g: PersonGroup<D>) => g.open.length + g.finished.length;
  const has = (g: PersonGroup<D>, id: string) => [...g.open, ...g.finished].some((d) => d.id === id);
  const not = (a: PersonGroup<D>, b: PersonGroup<D>) =>
    saidNo.some(([x, y]) => (has(a, x) && has(b, y)) || (has(a, y) && has(b, x)));
  groups.forEach((a, i) => {
    if (asked.has(a.name)) return;
    const b = groups
      .slice(i + 1)
      .find(
        (x) =>
          !asked.has(x.name) &&
          a.open.length + x.open.length > 0 &&
          !not(a, x) &&
          namesLookAlike(a.name, x.name),
      );
    if (!b) return;
    const better = size(b) - size(a) || capitals(b.name) - capitals(a.name);
    out.push(better > 0 ? { keep: b, other: a } : { keep: a, other: b });
    asked.add(a.name).add(b.name);
  });
  return out;
}
