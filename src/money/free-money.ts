import { type Currencies, isUsersCurrency, type Minor } from "./amount";
import {
  type CommitmentEntry,
  coveredMinor,
  inThisCycle,
  keepRoomMinor,
  keptLeftMinor,
  stillToPayMinor,
} from "./commitment";
import { type CycleEntries, type FreeEntries, freeIn, freeMoney, otherCurrency } from "./cycle";
import type { Day } from "./days";
import { type PotEntry, potView } from "./pot";
import { minorAtLeast } from "./rate";
import { goalLeftMinor, type SavingsGoalEntry } from "./savings-goal";
import type { SpendEntry } from "./spend";

/**
 * Use free money (spec 5, SAB-128): money left after the set-asides, sent by the
 * user to plain savings, a savings goal, a commitment or a pot. Every send lowers
 * free money by exactly its amount; none moves a place.
 */
export type FreeTo = "savings" | "goal" | "commitment" | "pot";

/**
 * The most free money that can be sent in one currency: what is free in it, and
 * never so much that free money as a whole drops below zero. Dollars reserved for
 * rupee set-asides (spec 8) are not free; with no rate to reserve at, none are
 * while rupees are short.
 */
export function sendableMinor(entries: FreeEntries, cur: string): Minor {
  const own = freeIn(entries, entries.spendingCurrency);
  if (cur === entries.spendingCurrency) return Math.max(0, Math.min(own, freeMoney(entries)));
  if (cur !== otherCurrency(entries)) return 0;
  const free = freeIn(entries, cur);
  if (own >= 0) return Math.max(0, free);
  const rate = entries.reserveRate ?? entries.countingRate;
  if (!rate) return 0;
  return Math.max(0, free - minorAtLeast(-own, rate, cur, entries.spendingCurrency));
}

/**
 * How far the set-asides are past the money there is for them, in one currency; 0
 * when all are covered. Dollars also cover the rupees short (spec 8), so dollars
 * are short by what those need past the free dollars; null when there is no rate
 * to work that out at.
 */
export function shortMinor(entries: FreeEntries, cur: string): Minor | null {
  const own = freeIn(entries, entries.spendingCurrency);
  if (cur === entries.spendingCurrency) {
    return own >= 0 ? 0 : Math.min(-own, Math.max(0, -freeMoney(entries)));
  }
  let needed = 0;
  if (own < 0) {
    const rate = entries.reserveRate ?? entries.countingRate;
    if (!rate) return null;
    needed = minorAtLeast(-own, rate, cur, entries.spendingCurrency);
  }
  return Math.max(0, needed - freeIn(entries, cur));
}

/**
 * What can be paid or moved on a commitment now with the rest of the set-asides
 * still covered (SAB-128): still to pay, less what the set-asides are short. A
 * coming-up one has only what is kept for it (SAB-100) and what is free.
 */
export function movableNowMinor(entries: FreeEntries, c: CommitmentEntry): Minor {
  const still = stillToPayMinor(c);
  const short = shortMinor(entries, c.currency);
  if (short === null) return 0;
  if (!entries.expectedSalaryOn || inThisCycle(c.dueOn, entries.expectedSalaryOn)) {
    return Math.max(0, still - short);
  }
  return Math.min(still, Math.max(0, keptLeftMinor(c) - short + sendableMinor(entries, c.currency)));
}

/** The links of a commitment that say who its amount belongs to. */
export type FreeCommitment = CommitmentEntry & {
  goalId?: string | null;
  planId?: string | null;
  personDebtId?: string | null;
  prepaymentId?: string | null;
};

/**
 * How much free money a commitment can take; null: as much as there is. One of
 * this cycle gets a higher amount, this cycle only: a bill or a plain savings
 * set-aside; what a plan, a person or a prepayment is owed is fixed. A coming-up
 * one is kept for (SAB-100), up to what is still to pay on it. Never a card bill
 * (its money is held already) or a goal share (send it to the goal).
 */
export function commitmentRoomMinor(c: FreeCommitment, expectedSalaryOn: Day): Minor | null {
  if (c.state !== "open" || c.kind === "card_bill" || c.goalId) return 0;
  if (!inThisCycle(c.dueOn, expectedSalaryOn)) return keepRoomMinor(c);
  return c.planId || c.personDebtId || c.prepaymentId ? 0 : null;
}

/** A commitment's amounts after free money was sent to it: what is set aside for it grows by exactly that. */
export function commitmentAfterSend(
  c: CommitmentEntry,
  amountMinor: Minor,
  expectedSalaryOn: Day,
): { plannedMinor: Minor; keptMinor: Minor } {
  const kept = c.keptMinor ?? 0;
  if (inThisCycle(c.dueOn, expectedSalaryOn)) {
    return { plannedMinor: Math.max(c.plannedMinor, coveredMinor(c)) + amountMinor, keptMinor: kept };
  }
  return {
    plannedMinor: c.plannedMinor,
    keptMinor: Math.max(Math.min(kept, c.plannedMinor), coveredMinor(c)) + amountMinor,
  };
}

/** A pot's amount this cycle after a send: that much more is left in it, also when it was used up. */
export function potAfterSend(p: PotEntry, spends: SpendEntry[], amountMinor: Minor): Minor {
  return Math.max(p.amountMinor, potView(p, spends).spentMinor) + amountMinor;
}

/** The cycle's entries as they are after a send, for "You can spend today" before it is saved. */
export function afterFreeSend<
  E extends Omit<CycleEntries, "commitments"> & {
    commitments: (CommitmentEntry & { id: string })[];
    pots: PotEntry[];
    expectedSalaryOn: Day;
  },
>(
  entries: E,
  s: { to: FreeTo; targetId: string | null; currency: string; amountMinor: Minor },
  today: Day,
): E {
  if (s.to === "pot") {
    const pots = entries.pots.map((p) =>
      p.id === s.targetId ? { ...p, amountMinor: potAfterSend(p, entries.spends, s.amountMinor) } : p,
    );
    return { ...entries, pots };
  }
  if (s.to === "commitment") {
    const commitments = entries.commitments.map((c) =>
      c.id === s.targetId ? { ...c, ...commitmentAfterSend(c, s.amountMinor, entries.expectedSalaryOn) } : c,
    );
    return { ...entries, commitments };
  }
  // Below zero: free money sent to savings.
  const sent = { currency: s.currency, amountMinor: -s.amountMinor, movedOn: today };
  return { ...entries, takenOut: [...(entries.takenOut ?? []), sent] };
}

/** How much more a goal can take: still to save, less what its open shares set aside already. */
export function goalRoomMinor(
  g: Pick<SavingsGoalEntry, "startMinor" | "movedMinor" | "takenOutMinor" | "targetMinor" | "stopped">,
  shareStillMinor: Minor,
): Minor {
  return g.stopped ? 0 : Math.max(0, goalLeftMinor(g) - shareStillMinor);
}

export type FreeSendProblem = "amount" | "currency" | "too_much" | "room";

/**
 * Checks one send: one of the user's currencies, above zero, at most the free
 * money in that currency and at most what the thing can take (null: no limit).
 */
export function checkFreeSend(
  input: { currency: string; amountMinor: number },
  ctx: Currencies & { sendableMinor: Minor; roomMinor: Minor | null },
): FreeSendProblem[] {
  if (!isUsersCurrency(input.currency, ctx)) return ["currency"];
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) return ["amount"];
  const out: FreeSendProblem[] = [];
  if (input.amountMinor > ctx.sendableMinor) out.push("too_much");
  if (ctx.roomMinor !== null && input.amountMinor > ctx.roomMinor) out.push("room");
  return out;
}
