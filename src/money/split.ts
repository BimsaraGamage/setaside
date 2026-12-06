import type { Minor } from "./amount";
import { type Day, isDay } from "./days";
import { PERSON_NAME_MAX } from "./people";
import { NOTE_MAX } from "./spend";

/**
 * Split a bill (SAB-91, spec 9): one step that makes the entries a shared bill
 * needs. Paid by me: my share is a spend and each other person's share is money
 * lent, all out of one place, so free money drops by the total now and comes back
 * as people pay. Someone else paid: only my share counts, as a spend, plus money
 * borrowed from the payer that came in as that same spend (no place moves); paying
 * them back is a payback on the back-by date. Several paid (SAB-100): I collect the
 * shares (money lent) and pay each payer back (money borrowed, a payback each).
 */

/** One other person's share of a bill paid by me: money lent to them. */
export interface SplitShare {
  personName: string;
  amountMinor: number;
  /** When they should pay it back; null for no date. */
  backBy: string | null;
}

/** One of several people who paid a bill (SAB-100): I pay them back what they paid. */
export interface SplitPayer {
  personName: string;
  amountMinor: number;
  /** When I pay them back: needed (null is refused). */
  backBy: string | null;
}

/** The most payers on one split. */
export const PAYERS_MAX = 10;

export type SplitPaidBy =
  | { kind: "me" }
  | { kind: "other"; personName: string; backBy: string | null }
  | { kind: "several"; payers: SplitPayer[] };

export interface SplitInput {
  /** What the bill was for: the spend's note. */
  what: string;
  /** The day of the bill: in the current cycle, not after today. */
  on: string;
  totalMinor: number;
  /** My share: a spend (none when 0, paid by me only). */
  myShareMinor: number;
  paidBy: SplitPaidBy;
  /**
   * Paid by me, or by several people (I collect): each other person's share, money
   * lent to them. Someone else paid: none (theirs are not mine to track).
   */
  shares: SplitShare[];
}

export type SplitProblem =
  | "what"
  | "on"
  | "total"
  | "my_share"
  | "shares"
  | "share"
  | "back_by"
  | "payer"
  | "payers"
  | "payers_sum"
  | "sum";

const whole = (n: number) => Number.isSafeInteger(n) && n > 0;
const nameOk = (n: string) => {
  const t = n.trim();
  return t.length > 0 && t.length <= PERSON_NAME_MAX;
};
const backByOk = (d: string | null, on: string) => d === null || (isDay(d) && d >= on);

/** What is left to place: the total less my share and the others' (0 when it adds up). */
export function splitLeftMinor(input: Pick<SplitInput, "totalMinor" | "myShareMinor" | "shares">): Minor {
  return input.totalMinor - input.myShareMinor - input.shares.reduce((t, s) => t + s.amountMinor, 0);
}

/**
 * An equal split of `totalMinor` among `people` (me first): everyone gets the
 * same whole minor units, and what does not divide goes to me, so the others' shares
 * are equal and it always adds up.
 */
export function equalShares(totalMinor: Minor, people: number): Minor[] {
  if (people < 1 || !Number.isSafeInteger(totalMinor) || totalMinor <= 0) return [];
  const each = Math.floor(totalMinor / people);
  const out = Array.from({ length: people }, () => each);
  out[0] = totalMinor - each * (people - 1);
  return out;
}

/** Checks a split (SAB-91). `today` and `cycleStartedOn` bound its day. */
export function checkSplit(input: SplitInput, ctx: { cycleStartedOn: Day; today: Day }): SplitProblem[] {
  const out: SplitProblem[] = [];
  const what = input.what.trim();
  if (!what || what.length > NOTE_MAX) out.push("what");
  const onOk = isDay(input.on) && input.on >= ctx.cycleStartedOn && input.on <= ctx.today;
  if (!onOk) out.push("on");
  const totalOk = whole(input.totalMinor);
  if (!totalOk) out.push("total");
  const on = onOk ? input.on : ctx.cycleStartedOn;
  if (input.paidBy.kind === "me" || input.paidBy.kind === "several") {
    if (!Number.isSafeInteger(input.myShareMinor) || input.myShareMinor < 0) out.push("my_share");
    if (input.paidBy.kind === "me" && input.shares.length === 0) out.push("shares");
    if (input.shares.some((s) => !nameOk(s.personName) || !whole(s.amountMinor))) out.push("share");
    if (input.shares.some((s) => !backByOk(s.backBy, on))) out.push("back_by");
    if (input.paidBy.kind === "several") {
      const payers = input.paidBy.payers;
      if (payers.length < 2 || payers.length > PAYERS_MAX) out.push("payers");
      const names = payers.map((p) => p.personName.trim().toLowerCase());
      if (
        payers.some((p) => !nameOk(p.personName) || !whole(p.amountMinor)) ||
        new Set(names).size < names.length
      ) {
        out.push("payer");
      }
      // Each payback needs a date: it is what sets the money aside to pay them back.
      if (payers.some((p) => p.backBy === null || !backByOk(p.backBy, on)) && !out.includes("back_by")) {
        out.push("back_by");
      }
      if (
        totalOk &&
        !out.includes("payer") &&
        payers.reduce((t, p) => t + p.amountMinor, 0) !== input.totalMinor
      ) {
        out.push("payers_sum");
      }
    }
    if (totalOk && !out.includes("share") && !out.includes("my_share") && splitLeftMinor(input) !== 0) {
      out.push("sum");
    }
  } else {
    if (!nameOk(input.paidBy.personName)) out.push("payer");
    if (!whole(input.myShareMinor)) out.push("my_share");
    else if (totalOk && input.myShareMinor > input.totalMinor) out.push("sum");
    if (input.shares.length > 0) out.push("shares");
    // A date is needed: the payback is what makes my share leave free money (the borrowed
    // money that came in as the spend cancels it), so no date would leave free money as if
    // nothing were owed.
    if (input.paidBy.backBy === null || !backByOk(input.paidBy.backBy, on)) out.push("back_by");
  }
  return out;
}

/** What a split saves (SAB-91), before ids: the server writes it, the phone shows its effect. */
export interface SplitEntries {
  /** My share as a spend in the spending currency; null when my share is 0. */
  spend: { amountMinor: Minor; note: string } | null;
  /** Paid by me: one lent entry per other person. */
  lent: SplitShare[];
  /**
   * Someone else paid: money borrowed from them (it came in as my spend, so no place
   * moves), paid back by a payback on `backBy`. Several paid (SAB-100): one per payer,
   * what they paid (it came in as my spend and the shares I collect).
   */
  borrowed: { personName: string; amountMinor: Minor; backBy: string | null }[];
}

/** The entries a checked split makes. */
export function splitEntries(input: SplitInput): SplitEntries {
  const note = input.what.trim();
  const spend = input.myShareMinor > 0 ? { amountMinor: input.myShareMinor, note } : null;
  if (input.paidBy.kind === "me") {
    return {
      spend,
      lent: input.shares.map((s) => ({ ...s, personName: s.personName.trim() })),
      borrowed: [],
    };
  }
  if (input.paidBy.kind === "several") {
    return {
      spend,
      lent: input.shares.map((s) => ({ ...s, personName: s.personName.trim() })),
      borrowed: input.paidBy.payers.map((p) => ({
        personName: p.personName.trim(),
        amountMinor: p.amountMinor,
        backBy: p.backBy,
      })),
    };
  }
  return {
    spend,
    lent: [],
    borrowed: [
      {
        personName: input.paidBy.personName.trim(),
        amountMinor: input.myShareMinor,
        backBy: input.paidBy.backBy,
      },
    ],
  };
}
