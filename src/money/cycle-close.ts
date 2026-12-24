import type { Minor } from "./amount";
import { type CommitmentEntry, inThisCycle, keptLeftMinor, stillToPayMinor } from "./commitment";
import { type CycleEntries, freeIn, freeMoney, otherCurrency } from "./cycle";
import { addDays, type Day } from "./days";
import { potView } from "./pot";
import { atRate, minorAtLeast } from "./rate";

/** Step 2's answer for one unpaid commitment (spec 3): Paid it · Carry to the new cycle · Drop. */
export type UnpaidChoice = "paid" | "carry" | "drop";

/** Step 3's answer when there is an overspend (spec 6). */
export type OverspendChoice = "take" | "ignore";

/**
 * Step 2's list (spec 3, 6): open commitments of the cycle that ends, due by
 * its expected salary day (late ones too). Ones due after it moved with step 4.
 */
export function unpaidAtEnd<C extends CommitmentEntry>(list: C[], expectedSalaryOn: Day): C[] {
  return list.filter((c) => c.state === "open" && inThisCycle(c.dueOn, expectedSalaryOn));
}

/** The ending cycle's entries; its commitments have ids (the step 2 choices name them). */
export type ClosingEntries = CycleEntries & { commitments?: (CommitmentEntry & { id: string })[] };

/** The leftover of the cycle that ends, in the spending currency (spec 6). */
export interface Leftover {
  /** Free money left (below zero when spent past it). */
  freeMinor: Minor;
  /** What is left in the pots in use. */
  potsMinor: Minor;
  /** Still to pay on the commitments dropped. */
  droppedMinor: Minor;
  /** Still to pay on the commitments carried: their set-aside money goes with them, it is not leftover. */
  carriedMinor: Minor;
  /**
   * Two currencies (spec 8): rupees short covered from the leftover dollars at
   * the reserve rate (bills first); 0 otherwise.
   */
  fromSalaryMinor: Minor;
  /**
   * Free money left + unused pot money + dropped (+ rupees short covered from
   * the dollars); below zero is an overspend.
   * Unpaid commitments (step 2) are answered first, so dropped money is in it
   * when the leftover is corrected and split (step 3).
   */
  leftoverMinor: Minor;
}

/**
 * Leftover (spec 6) = unspent free money + unused pot money + money of dropped
 * commitments. Paid it changes nothing: the money set aside for it was spent on it.
 */
export function leftoverOf(
  entries: ClosingEntries,
  choices: { id: string; choice: UnpaidChoice }[],
): Leftover {
  const cur = entries.spendingCurrency;
  const other = otherCurrency(entries);
  // The spending currency's own money: free dollars are the salary currency's leftover.
  const freeMinor = other ? freeIn(entries, cur) : freeMoney(entries);
  const own = heldIn(entries, choices, cur);
  const base = freeMinor + own.potsMinor + own.droppedMinor;
  const fromSalaryMinor = other ? coverFromSalary(entries, choices, base).rupees : 0;
  return {
    freeMinor,
    potsMinor: own.potsMinor,
    droppedMinor: own.droppedMinor,
    carriedMinor: own.carriedMinor,
    fromSalaryMinor,
    leftoverMinor: base + fromSalaryMinor,
  };
}

/** One currency's unused pot money, and still to pay on its dropped and carried commitments. */
function heldIn(entries: ClosingEntries, choices: { id: string; choice: UnpaidChoice }[], cur: string) {
  let potsMinor = 0;
  for (const p of entries.pots ?? []) {
    if (p.currency === cur && !p.archived) potsMinor += potView(p, entries.spends).leftMinor;
  }
  const byId = new Map(choices.map((c) => [c.id, c.choice]));
  let droppedMinor = 0;
  let carriedMinor = 0;
  for (const c of entries.commitments ?? []) {
    if (c.currency !== cur || c.state !== "open") continue;
    // A card bill's money is held for the card, not set aside: it is neither leftover nor carried (spec 6, 9).
    if (c.kind === "card_bill") continue;
    // A coming-up one moves on with step 4; money kept for it goes with it (SAB-100).
    if (!inThisCycle(c.dueOn, entries.expectedSalaryOn)) {
      carriedMinor += keptLeftMinor(c);
      continue;
    }
    const choice = byId.get(c.id);
    if (choice === "drop") droppedMinor += stillToPayMinor(c);
    if (choice === "carry") carriedMinor += stillToPayMinor(c);
  }
  return { potsMinor, droppedMinor, carriedMinor };
}

/** The salary currency's own leftover: free dollars + unused dollar pots + dropped dollar commitments. */
function rawSalaryLeftover(
  entries: ClosingEntries,
  choices: { id: string; choice: UnpaidChoice }[],
  cur: string,
): Minor {
  const held = heldIn(entries, choices, cur);
  // Dropped money joins the leftover; carried money goes with the commitment.
  return freeIn(entries, cur) + held.potsMinor + held.droppedMinor;
}

/**
 * Two currencies: still to pay on the salary currency's carried commitments.
 * Their set-aside money goes to the new cycle with them; it is not leftover.
 */
export function salaryCarriedOf(
  entries: ClosingEntries,
  choices: { id: string; choice: UnpaidChoice }[],
): Minor {
  const other = otherCurrency(entries);
  return other ? heldIn(entries, choices, other).carriedMinor : 0;
}

/**
 * Bills first at cycle end (spec 6, 8): rupees short (`rupeeLeftover` below
 * zero) are covered from the leftover dollars at the reserve rate, as far as
 * they go. The rupees covered and the dollars they take.
 */
function coverFromSalary(
  entries: ClosingEntries,
  choices: { id: string; choice: UnpaidChoice }[],
  rupeeLeftover: Minor,
): { rupees: Minor; dollars: Minor } {
  const other = otherCurrency(entries);
  const rate = entries.reserveRate ?? entries.countingRate;
  if (!other || !rate || rupeeLeftover >= 0) return { rupees: 0, dollars: 0 };
  const dollars = rawSalaryLeftover(entries, choices, other);
  if (dollars <= 0) return { rupees: 0, dollars: 0 };
  const cur = entries.spendingCurrency;
  const need = minorAtLeast(-rupeeLeftover, rate, other, cur);
  if (dollars >= need) return { rupees: -rupeeLeftover, dollars: need };
  return { rupees: atRate(dollars, rate, other, cur), dollars };
}

/**
 * Two currencies (spec 6, 8): the leftover held in the salary currency (free
 * dollars + unused dollar pots + dropped dollar commitments), less the dollars
 * that cover rupees short; null with one
 * currency. Split into dollar savings and the new cycle on salary day (item 16).
 * Below zero (dollar set-asides past the dollars) it is carried whole, so
 * nothing is lost or counted twice.
 */
export function salaryLeftoverOf(
  entries: ClosingEntries,
  choices: { id: string; choice: UnpaidChoice }[],
): Minor | null {
  const other = otherCurrency(entries);
  if (!other) return null;
  const cur = entries.spendingCurrency;
  const own = heldIn(entries, choices, cur);
  const rupees = freeIn(entries, cur) + own.potsMinor + own.droppedMinor;
  return rawSalaryLeftover(entries, choices, other) - coverFromSalary(entries, choices, rupees).dollars;
}

/**
 * The day a Paid it payment is dated: the commitment's due day, kept inside the
 * cycle that ends (its first day up to the day before the salary).
 */
export function paidItOn(dueOn: Day, cycleStartedOn: Day, receivedOn: Day): Day {
  const lastDay = receivedOn > cycleStartedOn ? addDays(receivedOn, -1) : cycleStartedOn;
  if (dueOn < cycleStartedOn) return cycleStartedOn;
  return dueOn > lastDay ? lastDay : dueOn;
}

/** Salary day's steps 2 and 3 (spec 6). */
export interface CloseInput {
  /** One choice for each unpaid commitment. */
  unpaid: { id: string; choice: UnpaidChoice }[];
  /**
   * "Actually have in hand", when it differs from the leftover; null keeps the
   * leftover. Below zero: actually overspent by that much, also when the app
   * counts a leftover (SAB-169).
   */
  inHandMinor: number | null;
  /** Part of the leftover (or what is in hand) sent to savings; the rest goes to the new cycle. */
  toSavingsMinor: number;
  /** Only when there is an overspend once corrected. */
  overspend: OverspendChoice | null;
  /**
   * Two currencies (item 16): dollars actually in hand, when they differ; null keeps
   * the dollar leftover. Below zero: actually overspent by that much (SAB-170).
   */
  salaryInHandMinor?: number | null;
  /** Two currencies: dollars sent to dollar savings; the rest carries over unconverted. */
  salaryToSavingsMinor?: number;
  /** Two currencies: the dollars' own choice, only when what was left was really an overspend (SAB-170). */
  salaryOverspend?: OverspendChoice | null;
}

/** Part of the leftover sent to goals, pots and the new cycle's commitments (SAB-128), by currency. */
export interface CloseSent {
  sentMinor?: Minor;
  /** Two currencies: of the salary currency's leftover. */
  salarySentMinor?: Minor;
}

/** "sent", "salary_sent": more sent to things than is left after savings. */
export type CloseProblem =
  | "unpaid"
  | "in_hand"
  | "to_savings"
  | "overspend"
  | "salary_in_hand"
  | "salary_to_savings"
  | "salary_overspend"
  | "sent"
  | "salary_sent";

const minor = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** The leftover, or what is actually in hand when corrected (spec 6); below zero is an overspend. */
export const keptMinor = (input: Pick<CloseInput, "inHandMinor">, leftoverMinor: Minor): Minor =>
  input.inHandMinor ?? leftoverMinor;

/** Checks steps 2 and 3 (spec 6). The phone shows the problems; the server refuses them. */
export function checkCycleClose(
  input: CloseInput,
  ctx: { unpaidIds: string[]; leftover: Leftover; salaryLeftoverMinor?: Minor | null } & CloseSent,
): CloseProblem[] {
  const sent = ctx.sentMinor ?? 0;
  const salarySent = ctx.salarySentMinor ?? 0;
  const out: CloseProblem[] = [];
  const ids = input.unpaid.map((u) => u.id);
  const want = new Set(ctx.unpaidIds);
  if (new Set(ids).size !== ids.length || ids.length !== want.size || ids.some((id) => !want.has(id))) {
    out.push("unpaid");
  }
  const inHand = keptMinor(input, ctx.leftover.leftoverMinor);
  // Below zero is an overspend: how much it really was.
  const inHandOk = Number.isSafeInteger(inHand);
  if (!inHandOk) out.push("in_hand");
  if (inHand >= 0) {
    if (!minor(input.toSavingsMinor) || (inHandOk && input.toSavingsMinor > inHand)) out.push("to_savings");
    // Savings and things together: at most what is in hand.
    else if (sent > 0 && inHandOk && input.toSavingsMinor + sent > inHand) out.push("sent");
    if (input.overspend !== null) out.push("overspend");
  } else {
    if (input.toSavingsMinor !== 0) out.push("to_savings");
    if (sent > 0) out.push("sent");
    if (input.overspend === null) out.push("overspend");
  }
  const dollarInHand = input.salaryInHandMinor ?? null;
  const dollarSaved = input.salaryToSavingsMinor ?? 0;
  const dollarChoice = input.salaryOverspend ?? null;
  const dollars = ctx.salaryLeftoverMinor ?? null;
  if (dollars === null || dollars < 0) {
    // One currency, or dollars below zero: carried whole, nothing to correct or save.
    if (dollarInHand !== null) out.push("salary_in_hand");
    if (dollarSaved !== 0) out.push("salary_to_savings");
    if (salarySent > 0) out.push("salary_sent");
    if (dollarChoice !== null) out.push("salary_overspend");
  } else if (dollarInHand !== null && dollarInHand < 0) {
    // Dollars left as counted, but really overspent (SAB-170): how much it really was.
    if (!Number.isSafeInteger(dollarInHand)) out.push("salary_in_hand");
    if (dollarSaved !== 0) out.push("salary_to_savings");
    if (salarySent > 0) out.push("salary_sent");
    if (dollarChoice === null) out.push("salary_overspend");
  } else {
    const inHandOk = dollarInHand === null || minor(dollarInHand);
    if (!inHandOk) out.push("salary_in_hand");
    if (!minor(dollarSaved) || (inHandOk && dollarSaved > (dollarInHand ?? dollars))) {
      out.push("salary_to_savings");
    } else if (salarySent > 0 && inHandOk && dollarSaved + salarySent > (dollarInHand ?? dollars)) {
      out.push("salary_sent");
    }
    if (dollarChoice !== null) out.push("salary_overspend");
  }
  return out;
}

/**
 * What the cycle that ends brings into the new one in the salary currency
 * (spec 6, 8), stored as the new cycle's second `leftover` income: the dollar
 * leftover (or what is in hand), split into dollar savings and unconverted
 * dollars, plus the carried dollar commitments' money. Below zero as the app
 * counts it, it is carried whole; dollars left that were really an overspend
 * (SAB-170) are taken from the new cycle's, or ignored.
 */
export function broughtInSalary(
  input: CloseInput,
  salaryLeftover: Minor,
  carriedMinor = 0,
): { amountMinor: Minor; toSavingsMinor: Minor; correctionMinor: Minor } {
  if (salaryLeftover < 0) {
    return { amountMinor: salaryLeftover + carriedMinor, toSavingsMinor: 0, correctionMinor: 0 };
  }
  const kept = input.salaryInHandMinor ?? salaryLeftover;
  if (kept < 0) {
    const taken = input.salaryOverspend === "take" ? kept : 0;
    return { amountMinor: taken + carriedMinor, toSavingsMinor: 0, correctionMinor: kept - salaryLeftover };
  }
  return {
    amountMinor: kept + carriedMinor,
    toSavingsMinor: input.salaryToSavingsMinor ?? 0,
    correctionMinor: kept - salaryLeftover,
  };
}

/**
 * What the cycle that ends brings into the new one (spec 6), stored as the new
 * cycle's `leftover` income: the leftover (or what is actually in hand), split
 * into savings and free money, plus the carried ones' set-aside money. An
 * overspend (as corrected) taken lowers the new free money; ignored, it is gone.
 */
export function broughtIn(
  input: CloseInput,
  leftover: Leftover,
): { amountMinor: Minor; toSavingsMinor: Minor; correctionMinor: Minor } {
  const l = leftover.leftoverMinor;
  const kept = keptMinor(input, l);
  if (kept < 0) {
    const taken = input.overspend === "take" ? kept : 0;
    return { amountMinor: taken + leftover.carriedMinor, toSavingsMinor: 0, correctionMinor: kept - l };
  }
  return {
    amountMinor: kept + leftover.carriedMinor,
    toSavingsMinor: input.toSavingsMinor,
    correctionMinor: kept - l,
  };
}
