import type { Minor } from "./amount";
import { addDays, type Day, suggestSalaryDay } from "./days";
import { type NextCycleInput, nextCyclePreview } from "./next-cycle";
import { goalLive, goalSharesLeft, type SavingsGoalEntry } from "./savings-goal";

/** A later by date for a goal, at which the next cycle is no longer over (SAB-153). */
export interface GoalFit {
  goalId: string;
  byOn: Day;
  /** Its next share with that date, in its own currency. */
  shareMinor: Minor;
}

/** The furthest a date is moved: ten years of pay days. Past it no date is worth saying. */
const MOST_LATER = 120;

/** The first `n` up to `MOST_LATER` that fits; more cycles never make a share bigger. */
function firstFit(fits: (n: number) => boolean): number | null {
  if (!fits(MOST_LATER)) return null;
  let low = 1;
  let high = MOST_LATER;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

/**
 * What would fix a next cycle that is over because of goals' shares (spec 6, SAB-153): the
 * first later by date at which it fits, worked out by the preview itself. One goal when moving
 * one is enough: the one that needs the fewest more cycles. Else every goal with a share, each
 * the same number of cycles later, which fit together. Empty when it is not over, when it is
 * over without the goals too, or when no date within ten years would do.
 */
export function goalFits(a: NextCycleInput): GoalFit[] {
  const now = nextCyclePreview(a);
  if (now.freeMinor === null || now.freeMinor >= 0) return [];
  const all = a.goals ?? [];
  const goals = all.filter((g) => goalLive(g) && (now.goalShares[g.id] ?? 0) > 0);
  const startedOn = a.expectedSalaryOn;

  /** The first by date that gives a goal `n` more shares than it has now: the day after its last pay day. */
  const later = (g: SavingsGoalEntry, n: number): Day => {
    const shares = goalSharesLeft({ startedOn, usualPayDay: a.usualPayDay, byOn: g.byOn }) + n;
    let day = startedOn;
    for (let i = 1; i < shares; i++) day = suggestSalaryDay(day, a.usualPayDay);
    return addDays(day, 1);
  };
  const preview = (moved: SavingsGoalEntry[], n: number) =>
    nextCyclePreview({ ...a, goals: all.map((g) => (moved.includes(g) ? { ...g, byOn: later(g, n) } : g)) });
  const least = (moved: SavingsGoalEntry[]) => firstFit((n) => (preview(moved, n).freeMinor ?? 0) >= 0);

  let best: { moved: SavingsGoalEntry[]; n: number } | null = null;
  for (const g of goals) {
    const n = least([g]);
    if (n !== null && (best === null || n < best.n)) best = { moved: [g], n };
  }
  if (best === null && goals.length > 1) {
    const n = least(goals);
    if (n !== null) best = { moved: goals, n };
  }
  if (best === null) return [];
  const { moved, n } = best;
  const { goalShares } = preview(moved, n);
  return moved.map((g) => ({ goalId: g.id, byOn: later(g, n), shareMinor: goalShares[g.id] ?? 0 }));
}
