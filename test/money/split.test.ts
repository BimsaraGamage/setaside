import { describe, expect, it } from "vitest";
import {
  type CycleEntries,
  checkPersonDebt,
  checkSplit,
  DEFAULT_REMINDERS,
  equalShares,
  freeMoney,
  type Reminder,
  reminders,
  reminderText,
  type SplitInput,
  splitEntries,
  splitLeftMinor,
} from "../../src/money";

// SAB-91 · Split a bill in one step, with a back-by date for each person (spec 9).

const ctx = { cycleStartedOn: "2026-11-25", today: "2026-12-04" };

/** A drinks night food: Rs 8,100.39 shared three ways, paid by me. */
const paidByMe: SplitInput = {
  what: "Drinks night food",
  on: "2026-12-03",
  totalMinor: 810_039,
  myShareMinor: 270_015,
  paidBy: { kind: "me" },
  shares: [
    { personName: "Elena", amountMinor: 270_012, backBy: "2026-12-26" },
    { personName: "Marco", amountMinor: 270_012, backBy: "2026-12-26" },
  ],
};

const paidByOther: SplitInput = {
  what: "Bottles",
  on: "2026-12-03",
  totalMinor: 1_200_000,
  myShareMinor: 300_000,
  paidBy: { kind: "other", personName: "Priya", backBy: "2026-12-10" },
  shares: [],
};

describe("equal shares (SAB-91)", () => {
  it("everyone gets the same; what does not divide goes to me, so it always adds up", () => {
    expect(equalShares(810_040, 3)).toEqual([270_014, 270_013, 270_013]);
    expect(equalShares(1_830_210, 7).reduce((t, n) => t + n, 0)).toBe(1_830_210);
    expect(equalShares(900, 3)).toEqual([300, 300, 300]);
  });

  it("nothing to split gives no shares", () => {
    expect(equalShares(0, 3)).toEqual([]);
    expect(equalShares(1_000, 0)).toEqual([]);
  });
});

describe("what is left to place (SAB-91)", () => {
  it("the total less my share and the others'", () => {
    expect(splitLeftMinor(paidByMe)).toBe(0);
    expect(splitLeftMinor({ ...paidByMe, myShareMinor: 100_000 })).toBe(170_015);
    expect(splitLeftMinor({ ...paidByMe, myShareMinor: 300_000 })).toBe(-29_985);
  });
});

describe("checking a split (SAB-91)", () => {
  it("a bill paid by me that adds up is fine", () => {
    expect(checkSplit(paidByMe, ctx)).toEqual([]);
  });

  it("shares must add up to the total", () => {
    expect(checkSplit({ ...paidByMe, myShareMinor: 100_000 }, ctx)).toEqual(["sum"]);
  });

  it("my share may be nothing when I paid but had none", () => {
    const s = { ...paidByMe, myShareMinor: 0, totalMinor: 540_024 };
    expect(checkSplit(s, ctx)).toEqual([]);
    expect(splitEntries(s).spend).toBeNull();
  });

  it("paid by me needs someone to share with, each with a name and an amount", () => {
    expect(checkSplit({ ...paidByMe, shares: [], myShareMinor: 810_039 }, ctx)).toEqual(["shares"]);
    const noName = { ...paidByMe, shares: [{ personName: " ", amountMinor: 540_024, backBy: null }] };
    expect(checkSplit(noName, ctx)).toEqual(["share"]);
    const zero = { ...paidByMe, shares: [{ personName: "Elena", amountMinor: 0, backBy: null }] };
    expect(checkSplit(zero, ctx)).toContain("share");
  });

  it("a back-by date is optional, and never before the bill's day", () => {
    const noDate = { ...paidByMe, shares: paidByMe.shares.map((s) => ({ ...s, backBy: null })) };
    expect(checkSplit(noDate, ctx)).toEqual([]);
    const early = {
      ...paidByMe,
      shares: [{ ...paidByMe.shares[0]!, backBy: "2026-12-02" }, paidByMe.shares[1]!],
    };
    expect(checkSplit(early, ctx)).toEqual(["back_by"]);
  });

  it("the bill's day is in the current cycle, not after today", () => {
    expect(checkSplit({ ...paidByMe, on: "2026-11-24" }, ctx)).toEqual(["on"]);
    expect(checkSplit({ ...paidByMe, on: "2026-12-05" }, ctx)).toEqual(["on"]);
  });

  it("it says what the bill was for", () => {
    expect(checkSplit({ ...paidByMe, what: "  " }, ctx)).toEqual(["what"]);
  });

  it("someone else paid: their name, my share above zero and at most the total, no one else's shares", () => {
    expect(checkSplit(paidByOther, ctx)).toEqual([]);
    expect(
      checkSplit({ ...paidByOther, paidBy: { kind: "other", personName: "", backBy: "2026-12-10" } }, ctx),
    ).toEqual(["payer"]);
    expect(checkSplit({ ...paidByOther, myShareMinor: 0 }, ctx)).toEqual(["my_share"]);
    expect(checkSplit({ ...paidByOther, myShareMinor: 1_300_000 }, ctx)).toEqual(["sum"]);
    expect(checkSplit({ ...paidByOther, shares: paidByMe.shares }, ctx)).toEqual(["shares"]);
  });

  it("someone else paid needs a back-by date: its payback is what takes my share out of free money", () => {
    const noDate = {
      ...paidByOther,
      paidBy: { kind: "other" as const, personName: "Priya", backBy: null },
    };
    expect(checkSplit(noDate, ctx)).toEqual(["back_by"]);
  });
});

describe("what a split saves and what it does to free money (SAB-91)", () => {
  const base: CycleEntries = {
    spendingCurrency: "LKR",
    expectedSalaryOn: "2026-12-25",
    startedOn: "2026-11-25",
    incomes: [
      {
        kind: "salary",
        currency: "LKR",
        amountMinor: 30_000_000,
        toSavingsMinor: 0,
        receivedOn: "2026-11-25",
      },
    ],
    spends: [],
  };

  it("paid by me: my share is a spend and each other person's share is money lent", () => {
    const e = splitEntries(paidByMe);
    expect(e.spend).toEqual({ amountMinor: 270_015, note: "Drinks night food" });
    expect(e.lent.map((l) => [l.personName, l.amountMinor, l.backBy])).toEqual([
      ["Elena", 270_012, "2026-12-26"],
      ["Marco", 270_012, "2026-12-26"],
    ]);
    expect(e.borrowed).toEqual([]);
    // Free money drops by the whole bill now.
    const after = freeMoney({
      ...base,
      spends: [{ spentOn: "2026-12-03", currency: "LKR", amountMinor: 270_015 }],
      lent: e.lent.map((l) => ({ currency: "LKR", amountMinor: l.amountMinor })),
    });
    expect(after).toBe(30_000_000 - 810_039);
  });

  it("someone else paid: only my share, as a spend, and I owe it to the payer", () => {
    const e = splitEntries(paidByOther);
    expect(e.spend).toEqual({ amountMinor: 300_000, note: "Bottles" });
    expect(e.lent).toEqual([]);
    expect(e.borrowed).toEqual([{ personName: "Priya", amountMinor: 300_000, backBy: "2026-12-10" }]);
    // The borrowed money came in as the spend; the payback sets my share aside: free money drops by my share.
    const after = freeMoney({
      ...base,
      incomes: [
        ...base.incomes,
        {
          kind: "borrowed",
          currency: "LKR",
          amountMinor: 300_000,
          toSavingsMinor: 0,
          receivedOn: "2026-12-03",
        },
      ],
      spends: [{ spentOn: "2026-12-03", currency: "LKR", amountMinor: 300_000 }],
      commitments: [
        { currency: "LKR", plannedMinor: 300_000, dueOn: "2026-12-10", state: "open", payments: [] },
      ],
    });
    expect(after).toBe(30_000_000 - 300_000);
  });
});

describe("a back-by date on money lent (SAB-91)", () => {
  const lend = { personName: "Elena", direction: "lent", currency: "LKR", amountMinor: 100_000 };
  const c = { spendingCurrency: "LKR", cycleStartedOn: "2026-11-25" };

  it("is optional, in this cycle or later", () => {
    expect(checkPersonDebt(lend, c)).toEqual([]);
    expect(checkPersonDebt({ ...lend, backBy: "2026-12-26" }, c)).toEqual([]);
    expect(checkPersonDebt({ ...lend, backBy: "2026-11-24" }, c)).toEqual(["back_by"]);
  });

  it("only money lent has one", () => {
    expect(checkPersonDebt({ ...lend, direction: "borrowed", backBy: "2026-12-26" }, c)).toEqual(["back_by"]);
  });
});

describe("money lent not back by its date (SAB-91: like a late payback)", () => {
  const elena = {
    id: "p1",
    personName: "Elena",
    direction: "lent" as const,
    currency: "LKR",
    amountMinor: 270_012,
    backMinor: 0,
    settledOn: null,
    backBy: "2026-11-10",
  };
  const entries: CycleEntries = {
    dayChoices: [{ dayOn: "2026-11-10", choice: "spread" }],
    spendingCurrency: "LKR",
    startedOn: "2026-11-01",
    expectedSalaryOn: "2026-11-25",
    incomes: [
      {
        kind: "salary",
        currency: "LKR",
        amountMinor: 3_000_000,
        toSavingsMinor: 0,
        receivedOn: "2026-11-01",
      },
    ],
    spends: [],
  };
  const run = (people: (typeof elena)[], today = "2026-11-10", settings = DEFAULT_REMINDERS) =>
    reminders({
      entries: { ...entries, dayChoices: [{ dayOn: today, choice: "spread" }] },
      commitments: [],
      pots: [],
      today,
      time: "08:00",
      settings,
      people,
    }).filter((r) => r.kind === "back_late");

  it("reminds from the back-by day, with what is still owed, and says how late", () => {
    const today = run([{ ...elena, backMinor: 70_012 }]);
    expect(today).toEqual([
      {
        kind: "back_late",
        id: "p1",
        personName: "Elena",
        backBy: "2026-11-10",
        lateDays: 0,
        owedMinor: 200_000,
        currency: "LKR",
      },
    ]);
    expect(reminderText(today[0] as Reminder)).toBe("Elena owes Rs 2,000 · back by today");
    const late = run([elena], "2026-11-12");
    expect(reminderText(late[0] as Reminder)).toBe("Elena owes Rs 2,700.12 · back by 10 Nov, 2 days late");
  });

  it("not before the date, not once back or settled, not on money borrowed or with no date", () => {
    expect(run([{ ...elena, backBy: "2026-11-11" }])).toEqual([]);
    expect(run([{ ...elena, backMinor: 270_012 }])).toEqual([]);
    expect(run([{ ...elena, settledOn: "2026-11-09" as never }])).toEqual([]);
    expect(run([{ ...elena, direction: "borrowed" as never }])).toEqual([]);
    expect(run([{ ...elena, backBy: null as never }])).toEqual([]);
  });

  it("goes with the bill due today / overdue switch", () => {
    expect(run([elena], "2026-11-10", { ...DEFAULT_REMINDERS, dueToday: false })).toEqual([]);
  });
});
