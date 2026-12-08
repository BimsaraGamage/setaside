import { describe, expect, it } from "vitest";
import {
  type ClosingEntries,
  type CommitmentEntry,
  type CycleEntries,
  checkGotBack,
  checkSplit,
  freeMoney,
  keepRoomMinor,
  keepTargets,
  keptCarriedMinor,
  keptLeftMinor,
  leftoverOf,
  nextCyclePreview,
  type SplitInput,
  salaryDayDrafts,
  setAsideMinor,
  splitEntries,
} from "../../src/money";

// SAB-100 · A bill paid by several friends, and money back kept for the payback it is owed on.

const ctx = { cycleStartedOn: "2026-11-25", today: "2026-12-04" };
const C = "LKR";
const EXPECTED = "2026-12-25";

/**
 * The drinks night: Rs 25,137.64, food Rs 18,882.70 paid by Dilka, bottles Rs 6,254.94
 * paid by Shameera, shared by seven. I collect the shares and pay the two back.
 */
const share = 359_109; // 25,137.64 ÷ 7, rounded down; what does not divide is mine
const drinks: SplitInput = {
  what: "Drinks night",
  on: "2026-12-03",
  totalMinor: 2_513_764,
  myShareMinor: 2_513_764 - share * 6,
  paidBy: {
    kind: "several",
    payers: [
      { personName: "Dilka", amountMinor: 1_888_270, backBy: "2027-01-15" },
      { personName: "Shameera", amountMinor: 625_494, backBy: "2027-01-15" },
    ],
  },
  shares: ["Dilka", "Shameera", "Janith", "Niyomal", "Ravi", "Kasun"].map((personName) => ({
    personName,
    amountMinor: share,
    backBy: "2026-12-20",
  })),
};

describe("a split paid by several people (SAB-100)", () => {
  it("adds up: fine", () => {
    expect(checkSplit(drinks, ctx)).toEqual([]);
  });

  it("what the payers paid must add up to the total", () => {
    const p = drinks.paidBy.kind === "several" ? drinks.paidBy.payers : [];
    const short = {
      ...drinks,
      paidBy: { kind: "several" as const, payers: [p[0]!, { ...p[1]!, amountMinor: 1 }] },
    };
    expect(checkSplit(short, ctx)).toEqual(["payers_sum"]);
  });

  it("needs at least two payers, each with a name, an amount and a back-by date", () => {
    const p = drinks.paidBy.kind === "several" ? drinks.paidBy.payers : [];
    const one = {
      ...drinks,
      paidBy: { kind: "several" as const, payers: [{ ...p[0]!, amountMinor: 2_513_764 }] },
    };
    expect(checkSplit(one, ctx)).toEqual(["payers"]);
    const noName = {
      ...drinks,
      paidBy: { kind: "several" as const, payers: [{ ...p[0]!, personName: " " }, p[1]!] },
    };
    expect(checkSplit(noName, ctx)).toContain("payer");
    const noDate = {
      ...drinks,
      paidBy: { kind: "several" as const, payers: [{ ...p[0]!, backBy: null }, p[1]!] },
    };
    expect(checkSplit(noDate, ctx)).toEqual(["back_by"]);
    const same = {
      ...drinks,
      paidBy: { kind: "several" as const, payers: [p[0]!, { ...p[1]!, personName: "dilka" }] },
    };
    expect(checkSplit(same, ctx)).toEqual(["payer"]);
  });

  it("my share and the others' shares must add up to the total too", () => {
    expect(checkSplit({ ...drinks, myShareMinor: 1 }, ctx)).toEqual(["sum"]);
  });

  it("saves my share as a spend, each share as money lent and each payer as money borrowed", () => {
    const e = splitEntries(drinks);
    expect(e.spend).toEqual({ amountMinor: drinks.myShareMinor, note: "Drinks night" });
    expect(e.lent).toHaveLength(6);
    expect(e.borrowed).toEqual([
      { personName: "Dilka", amountMinor: 1_888_270, backBy: "2027-01-15" },
      { personName: "Shameera", amountMinor: 625_494, backBy: "2027-01-15" },
    ]);
  });

  it("counts my share once: free money drops by the whole bill when paybacks are due, and rises as friends pay", () => {
    const base: CycleEntries = {
      spendingCurrency: C,
      expectedSalaryOn: EXPECTED,
      startedOn: "2026-11-25",
      incomes: [
        { kind: "salary", currency: C, amountMinor: 30_000_000, toSavingsMinor: 0, receivedOn: "2026-11-25" },
      ],
      spends: [],
    };
    const e = splitEntries(drinks);
    const entries = (dueOn: string, back: number): CycleEntries => ({
      ...base,
      incomes: [
        ...base.incomes,
        ...e.borrowed.map((b) => ({
          kind: "borrowed" as const,
          currency: C,
          amountMinor: b.amountMinor,
          toSavingsMinor: 0,
          receivedOn: "2026-12-03",
        })),
        ...(back ? [{ kind: "paid_back" as const, currency: C, amountMinor: back, toSavingsMinor: 0 }] : []),
      ],
      spends: [{ spentOn: "2026-12-03", currency: C, amountMinor: drinks.myShareMinor }],
      lent: e.lent.map((l) => ({ currency: C, amountMinor: l.amountMinor })),
      commitments: e.borrowed.map((b) => ({
        currency: C,
        plannedMinor: b.amountMinor,
        dueOn,
        state: "open" as const,
      })),
    });
    // Paybacks due this cycle: out by the whole bill now.
    expect(freeMoney(entries("2026-12-20", 0))).toBe(30_000_000 - 2_513_764);
    // Everyone pays me back: out by my share only.
    expect(freeMoney(entries("2026-12-20", share * 6))).toBe(30_000_000 - drinks.myShareMinor);
  });
});

/** Pay back Dilka, due next cycle (coming up), with money kept for it. */
const payback = (more: Partial<Omit<CommitmentEntry, "kind"> & { id: string; name: string }> = {}) => ({
  id: "dilka",
  name: "Pay back Dilka",
  recurringId: null,
  kind: "person_payback" as const,
  currency: C,
  plannedMinor: 1_888_270,
  dueOn: "2027-01-15",
  state: "open" as const,
  payments: [],
  ...more,
});

describe("money kept for a payback that is coming up (SAB-100)", () => {
  it("is set aside now, so money back does not look spendable", () => {
    expect(setAsideMinor([payback()], EXPECTED, C)).toBe(0);
    expect(setAsideMinor([payback({ keptMinor: 359_109 })], EXPECTED, C)).toBe(359_109);
  });

  it("a payment uses the kept money first", () => {
    const paid = payback({
      keptMinor: 500_000,
      payments: [{ amountMinor: 300_000, currency: C, paidOn: "2026-12-10" }],
    });
    expect(keptLeftMinor(paid)).toBe(200_000);
    expect(setAsideMinor([paid], EXPECTED, C)).toBe(200_000);
  });

  it("changes nothing on one due this cycle: all of it is set aside anyway", () => {
    const due = payback({ dueOn: "2026-12-20", keptMinor: 500_000 });
    expect(setAsideMinor([due], EXPECTED, C)).toBe(1_888_270);
  });

  it("never counts more than the payback", () => {
    expect(keptLeftMinor(payback({ keptMinor: 9_999_999 }))).toBe(1_888_270);
  });

  it("room to keep: still to pay less what is kept", () => {
    expect(keepRoomMinor(payback({ keptMinor: 888_270 }))).toBe(1_000_000);
  });
});

describe("which payback money back can be kept for (SAB-100)", () => {
  const lines = [
    { ...payback(), personDebtId: "d1", splitId: "s1" },
    {
      ...payback({ id: "sham", name: "Pay back Shameera", plannedMinor: 625_494 }),
      personDebtId: "d2",
      splitId: "s1",
    },
    {
      ...payback({ id: "soon", name: "Pay back Asha", dueOn: "2026-12-20" }),
      personDebtId: "d3",
      splitId: null,
    },
    {
      ...payback({ id: "full", name: "Pay back Nimal", keptMinor: 1_888_270 }),
      personDebtId: "d4",
      splitId: null,
    },
  ];

  it("open paybacks coming up with room left; the split's own first", () => {
    expect(keepTargets(lines, EXPECTED, "s1").map((t) => [t.id, t.ofSplit])).toEqual([
      ["dilka", true],
      ["sham", true],
    ]);
    expect(keepTargets(lines, EXPECTED, null).map((t) => [t.id, t.ofSplit])).toEqual([
      ["dilka", false],
      ["sham", false],
    ]);
  });

  it("two paybacks with one name: the one due by salary day is set aside already, so only the later one is offered (SAB-104)", () => {
    const sameName = [
      {
        ...payback({ id: "dec", name: "Pay back dilka", dueOn: "2026-12-16" }),
        personDebtId: "d5",
        splitId: null,
      },
      {
        ...payback({ id: "jan", name: "Pay back dilka", dueOn: "2027-01-15" }),
        personDebtId: "d6",
        splitId: null,
      },
    ];
    expect(keepTargets(sameName, EXPECTED, null).map((t) => [t.id, t.commitment.dueOn])).toEqual([
      ["jan", "2027-01-15"],
    ]);
  });
});

describe("Got it back with some kept for a payback (SAB-100)", () => {
  const lent = { direction: "lent" as const, amountMinor: 359_109, backMinor: 0, settledOn: null };

  it("keeps at most what is not sent to savings, and at most the payback's room", () => {
    expect(
      checkGotBack({ amountMinor: 359_109, toSavingsMinor: 0, keepMinor: 359_109 }, lent, 1_888_270),
    ).toEqual([]);
    expect(
      checkGotBack({ amountMinor: 359_109, toSavingsMinor: 100, keepMinor: 359_109 }, lent, 1_888_270),
    ).toEqual(["keep"]);
    expect(
      checkGotBack({ amountMinor: 359_109, toSavingsMinor: 0, keepMinor: 359_109 }, lent, 1_000),
    ).toEqual(["keep"]);
    expect(checkGotBack({ amountMinor: 359_109, toSavingsMinor: 0, keepMinor: -1 }, lent, 1_888_270)).toEqual(
      ["keep"],
    );
  });
});

describe("kept money at salary day (SAB-100)", () => {
  const entries = (keptMinor: number): ClosingEntries => ({
    spendingCurrency: C,
    startedOn: "2026-11-25",
    expectedSalaryOn: EXPECTED,
    incomes: [
      { kind: "salary", currency: C, amountMinor: 10_000_000, toSavingsMinor: 0 },
      { kind: "paid_back", currency: C, amountMinor: keptMinor, toSavingsMinor: 0 },
    ],
    spends: [],
    commitments: [payback({ keptMinor })],
    pots: [],
  });

  it("goes with the payback into the new cycle, not into the leftover", () => {
    const l = leftoverOf(entries(359_109), []);
    expect(l.leftoverMinor).toBe(10_000_000);
    expect(l.carriedMinor).toBe(359_109);
  });

  it("the payback moves on with its kept money, at most its new amount", () => {
    const [row] = salaryDayDrafts({
      recurring: [],
      comingUp: [payback({ keptMinor: 359_109 })],
      startedOn: EXPECTED,
    });
    expect(row?.keptMinor).toBe(359_109);
    expect(keptCarriedMinor(payback({ keptMinor: 359_109 }), 1_888_270)).toBe(359_109);
    expect(keptCarriedMinor(payback({ keptMinor: 359_109 }), 100_000)).toBe(100_000);
  });

  it("the next cycle preview only counts what the kept money does not cover", () => {
    const p = nextCyclePreview({
      spendingCurrency: C,
      expectedSalaryOn: EXPECTED,
      usualPayDay: 25,
      salaryMinor: 10_000_000,
      commitments: [payback({ keptMinor: 888_270 })],
      recurring: [],
      pots: [],
      prepayments: [],
      plans: [],
    });
    expect(p.items).toEqual([{ group: "people", name: "Pay back Dilka", currency: C, minor: 1_000_000 }]);
  });
});
