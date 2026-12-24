import { describe, expect, it } from "vitest";
import { type GoalFit, goalFits, nextCyclePreview, type SavingsGoalEntry } from "../../src/money";

// A goal's share too big for the next cycle (spec 6, SAB-153): the nearest later date at which it fits.

const trip: SavingsGoalEntry = {
  id: "g1",
  name: "Trip",
  currency: "LKR",
  targetMinor: 30_000_000,
  byOn: "2027-02-01",
  startMinor: 0,
  stopped: false,
  movedMinor: 0,
  shareCount: 1,
};
const laptop: SavingsGoalEntry = { ...trip, id: "g2", name: "Laptop" };

/** Rs 150,000 salary from 25 Nov, less `billMinor` of bills. */
const at = (billMinor: number, goals: SavingsGoalEntry[], more = {}) => ({
  spendingCurrency: "LKR",
  expectedSalaryOn: "2026-11-25",
  usualPayDay: 25,
  salaryMinor: 15_000_000,
  commitments: [],
  recurring: [
    {
      id: "r",
      name: "Rent",
      kind: "bill" as const,
      currency: "LKR",
      usualAmountMinor: billMinor,
      usualDay: 1,
      active: true,
    },
  ],
  pots: [],
  prepayments: [],
  plans: [],
  goals,
  ...more,
});
type At = ReturnType<typeof at>;

const freeWith = (a: At, fits: GoalFit[]) =>
  nextCyclePreview({
    ...a,
    goals: a.goals.map((g) => ({ ...g, byOn: fits.find((f) => f.goalId === g.id)?.byOn ?? g.byOn })),
  }).freeMinor;

describe("a goal's share too big for the next cycle (spec 6, SAB-153)", () => {
  it("the first later date whose share fits what the salary leaves", () => {
    // 1 Feb: 25 Nov, Dec, Jan = 3 shares of Rs 100,000; Rs 60,000 is left for it: 5 shares, past the pay day in March.
    const a = at(9_000_000, [trip]);
    expect(nextCyclePreview(a).freeMinor).toBe(-4_000_000);
    const fits = goalFits(a);
    expect(fits).toEqual([{ goalId: "g1", byOn: "2027-03-26", shareMinor: 6_000_000 }]);
    expect(freeWith(a, fits)).toBe(0);
    // One day sooner is one share fewer: over again.
    expect(freeWith(a, [{ goalId: "g1", byOn: "2027-03-25", shareMinor: 0 }])).toBeLessThan(0);
  });

  it("nothing when it fits already, or there is no salary to compare with", () => {
    expect(goalFits(at(5_000_000, [trip]))).toEqual([]);
    expect(goalFits(at(9_000_000, [trip], { salaryMinor: null }))).toEqual([]);
  });

  it("nothing when it is over without the goal too, or the rest takes the whole salary", () => {
    expect(goalFits(at(16_000_000, [trip]))).toEqual([]);
    expect(goalFits(at(15_000_000, [trip]))).toEqual([]);
  });

  it("nothing when only a date more than ten years off would do", () => {
    expect(goalFits(at(14_990_000, [trip]))).toEqual([]);
  });

  it("nothing for a stopped or reached goal", () => {
    expect(goalFits(at(15_500_000, [{ ...trip, stopped: true }]))).toEqual([]);
    expect(goalFits(at(15_500_000, [{ ...trip, movedMinor: 30_000_000 }]))).toEqual([]);
  });

  it("a by date that has passed gets a new one", () => {
    const a = at(5_000_000, [{ ...trip, byOn: "2026-11-01" }]);
    expect(goalFits(a)).toEqual([{ goalId: "g1", byOn: "2027-01-26", shareMinor: 10_000_000 }]);
  });

  it("several goals: the one that needs the fewest more cycles, alone", () => {
    const small = { ...laptop, targetMinor: 6_000_000 };
    const a = at(4_000_000, [small, trip]);
    // Rs 20,000 + Rs 100,000 against Rs 110,000: Trip one cycle later is Rs 75,000; Laptop would need 3 more at Rs 10,000.
    expect(goalFits(a)).toEqual([{ goalId: "g1", byOn: "2027-02-26", shareMinor: 7_500_000 }]);
  });

  it("several goals, none enough alone: each the same number of cycles later, fitting together", () => {
    const a = at(9_000_000, [trip, laptop]);
    const fits = goalFits(a);
    expect(fits.map((f) => f.goalId)).toEqual(["g1", "g2"]);
    // Rs 60,000 for both: 10 shares of Rs 30,000 each.
    expect(fits).toEqual([
      { goalId: "g1", byOn: "2027-08-26", shareMinor: 3_000_000 },
      { goalId: "g2", byOn: "2027-08-26", shareMinor: 3_000_000 },
    ]);
    expect(freeWith(a, fits)).toBe(0);
  });

  it("a goal in the salary currency fits at the counting rate", () => {
    const dollars = { ...trip, currency: "USD", targetMinor: 120_000 };
    // $500 salary at 300 = Rs 150,000; $400 a cycle = Rs 120,000; Rs 90,000 of bills leaves $200.
    const a = at(9_000_000, [dollars], {
      salaryCurrency: "USD",
      countingRate: "300",
      salaryMinor: 50_000,
    });
    const fits = goalFits(a);
    expect(fits).toEqual([{ goalId: "g1", byOn: "2027-04-26", shareMinor: 20_000 }]);
    expect(freeWith(a, fits)).toBe(0);
  });
});
