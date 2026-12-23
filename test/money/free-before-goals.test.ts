import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type CycleEntries,
  type FreeCommitment,
  freeBeforeGoals,
  freeMoney,
  todayView,
} from "../../src/money";

// SAB-137 · Free before goals: free money plus this cycle's goal shares still to move (spec 5, 8, 10).

const C = "LKR";
const D = "USD";
const TODAY = "2026-11-10";
const SALARY = "2026-11-25";

type Entries = CycleEntries & { commitments: FreeCommitment[] };

const base = (
  heldMinor: number,
  commitments: FreeCommitment[],
  more: Partial<CycleEntries> = {},
): Entries => ({
  spendingCurrency: C,
  startedOn: "2026-11-01",
  expectedSalaryOn: SALARY,
  incomes: [{ kind: "salary", currency: C, amountMinor: heldMinor, toSavingsMinor: 0 }],
  spends: [],
  ...more,
  commitments,
});
const two = (rupees: number, dollars: number, commitments: FreeCommitment[], rate: string | null = "300") =>
  base(0, commitments, {
    salaryCurrency: D,
    countingRate: rate,
    reserveRate: rate,
    incomes: [
      { kind: "salary", currency: C, amountMinor: rupees, toSavingsMinor: 0 },
      { kind: "salary", currency: D, amountMinor: dollars, toSavingsMinor: 0 },
    ],
  });
const bill = (plannedMinor: number, more: Partial<FreeCommitment> = {}): FreeCommitment => ({
  currency: C,
  plannedMinor,
  dueOn: "2026-11-20",
  state: "open",
  kind: "bill",
  ...more,
});
const share = (plannedMinor: number, more: Partial<FreeCommitment> = {}) =>
  bill(plannedMinor, { kind: "savings", goalId: "g1", ...more });
const moved = (amountMinor: number, currency = C) => ({
  payments: [{ amountMinor, currency, paidOn: "2026-11-05" }],
});

describe("free before goals", () => {
  it("adds back the share still to move: Rs 100,000 held, Rs 60,000 bills, Rs 30,000 goals", () => {
    const e = base(10_000_000, [bill(6_000_000), share(3_000_000)]);
    expect(freeMoney(e)).toBe(1_000_000);
    expect(freeBeforeGoals(e)).toEqual({
      freeMinor: 4_000_000,
      stillToMove: [{ currency: C, minor: 3_000_000 }],
    });
  });

  it("leaves out what was already moved to the goal", () => {
    const e = base(10_000_000, [bill(6_000_000), share(3_000_000, moved(1_000_000))]);
    expect(freeBeforeGoals(e)).toEqual({
      freeMinor: 3_000_000,
      stillToMove: [{ currency: C, minor: 2_000_000 }],
    });
  });

  it("several goals add up", () => {
    const e = base(10_000_000, [share(3_000_000), share(2_000_000, { goalId: "g2" })]);
    expect(freeBeforeGoals(e)).toEqual({
      freeMinor: 10_000_000,
      stillToMove: [{ currency: C, minor: 5_000_000 }],
    });
  });

  it("nothing still to move: no line", () => {
    expect(freeBeforeGoals(base(10_000_000, [bill(6_000_000)]))).toBeNull();
    expect(freeBeforeGoals(base(10_000_000, [share(3_000_000, moved(3_000_000))]))).toBeNull();
    // Moved in part and finished: the rest is free money already.
    expect(
      freeBeforeGoals(base(10_000_000, [share(3_000_000, { state: "finished", ...moved(1_000_000) })])),
    ).toBeNull();
    // Due after the salary day: next cycle's, not set aside now.
    expect(freeBeforeGoals(base(10_000_000, [share(3_000_000, { dueOn: "2026-12-05" })]))).toBeNull();
  });

  it("a savings set-aside of no goal stays set aside", () => {
    const plain = bill(2_000_000, { kind: "savings", goalId: null });
    expect(freeBeforeGoals(base(10_000_000, [plain]))).toBeNull();
    expect(freeBeforeGoals(base(10_000_000, [plain, share(3_000_000)]))?.freeMinor).toBe(8_000_000);
  });

  it("free money below zero: what there is before goals, also when that is below zero", () => {
    const short = base(10_000_000, [bill(8_000_000), share(3_000_000)]);
    expect(freeMoney(short)).toBe(-1_000_000);
    expect(freeBeforeGoals(short)?.freeMinor).toBe(2_000_000);
    const shorter = base(10_000_000, [bill(11_000_000), share(3_000_000)]);
    expect(freeBeforeGoals(shorter)?.freeMinor).toBe(-1_000_000);
  });

  it("two currencies: each share in its own, counted like free money", () => {
    // Rs 10,000 and $300; rent Rs 40,000 needs $100. Before goals $200 = Rs 60,000.
    const e = two(1_000_000, 300_00, [bill(4_000_000), share(50_00, { currency: D })]);
    expect(freeMoney(e)).toBe(4_500_000);
    expect(freeBeforeGoals(e)).toEqual({
      freeMinor: 6_000_000,
      stillToMove: [{ currency: D, minor: 50_00 }],
    });
    const both = two(5_000_000, 300_00, [share(50_00, { currency: D }), share(2_000_000)]);
    expect(freeBeforeGoals(both)).toEqual({
      freeMinor: 14_000_000,
      stillToMove: [
        { currency: C, minor: 2_000_000 },
        { currency: D, minor: 50_00 },
      ],
    });
  });

  it("a dollar share with no rate changes nothing in the number: no line", () => {
    expect(freeBeforeGoals(two(1_000_000, 300_00, [share(50_00, { currency: D })], null))).toBeNull();
  });

  it("one currency: always free money plus what is still to move; free money and today never change", async () => {
    const amount = fc.integer({ min: 0, max: 20_000_000 });
    await fc.assert(
      fc.property(amount, amount, amount, amount, (held, rent, planned, paid) => {
        const e = base(held, [bill(rent), share(planned, moved(paid))]);
        const before = structuredClone(e);
        const view = todayView(e, TODAY);
        const r = freeBeforeGoals(e);
        const still = Math.max(0, planned - paid);
        expect(r?.freeMinor ?? view.freeMinor).toBe(view.freeMinor + still);
        expect(r === null).toBe(still === 0);
        expect(e).toEqual(before);
        expect(todayView(e, TODAY)).toEqual(view);
      }),
    );
  });

  it("two currencies: never less than free money", async () => {
    const rupees = fc.integer({ min: 0, max: 20_000_000 });
    const dollars = fc.integer({ min: 0, max: 100_000 });
    await fc.assert(
      fc.property(rupees, dollars, rupees, dollars, rupees, (lkr, usd, rent, usdShare, lkrShare) => {
        const e = two(lkr, usd, [bill(rent), share(usdShare, { currency: D }), share(lkrShare)]);
        const r = freeBeforeGoals(e);
        if (r) expect(r.freeMinor).toBeGreaterThan(freeMoney(e));
      }),
    );
  });
});
