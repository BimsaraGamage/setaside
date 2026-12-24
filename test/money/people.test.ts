import { describe, expect, it } from "vitest";
import {
  byPerson,
  checkGotBack,
  checkGotBackChange,
  checkPayback,
  checkPersonChange,
  checkPersonDebt,
  debtProgress,
  freeMoney,
  namesLookAlike,
  owedTotals,
  PERSON_NAME_MAX,
  paybackFillMinor,
  paybackName,
  samePersonAsks,
  todayView,
} from "../../src/money";

// Item 20 · People. Each case names the rule it checks (spec 9).

const ctx = { spendingCurrency: "LKR", cycleStartedOn: "2026-11-25" };
const two = { ...ctx, salaryCurrency: "USD" };

const lent = { direction: "lent" as const, amountMinor: 1_000_000, backMinor: 0, settledOn: null };
const borrowed = { ...lent, direction: "borrowed" as const };

describe("who owes what (spec 9)", () => {
  it("still owed = the amount less what is back", () => {
    expect(debtProgress({ ...lent, backMinor: 400_000 })).toEqual({ owedMinor: 600_000, closed: false });
  });

  it("an entry with nothing owed closes by itself", () => {
    expect(debtProgress({ ...lent, backMinor: 1_000_000 })).toEqual({ owedMinor: 0, closed: true });
  });

  it("Settled closes an entry whatever is still owed", () => {
    expect(debtProgress({ ...lent, settledOn: "2026-11-30" })).toEqual({
      owedMinor: 1_000_000,
      closed: true,
    });
  });

  it("more back than the amount owes nothing (a payback paid over)", () => {
    expect(debtProgress({ ...borrowed, backMinor: 1_200_000 }).owedMinor).toBe(0);
  });
});

describe("Lend: lowers free money now (spec 9)", () => {
  const base = {
    spendingCurrency: "LKR",
    expectedSalaryOn: "2026-12-25",
    startedOn: "2026-11-25",
    incomes: [{ kind: "salary" as const, currency: "LKR", amountMinor: 30_000_000, toSavingsMinor: 0 }],
    spends: [],
  };

  it("comes out of free money in its currency at once", () => {
    expect(freeMoney({ ...base, lent: [{ currency: "LKR", amountMinor: 1_000_000 }] })).toBe(29_000_000);
  });

  it("counts at once, also at the start of today (not a spend)", () => {
    const e = { ...base, lent: [{ currency: "LKR", amountMinor: 3_000_000 }] };
    // 270,000 over 30 days: 9,000 a day.
    expect(todayView(e, "2026-11-25").allowanceMinor).toBe(900_000);
  });

  it("money lent in the other currency comes out of that currency's money (spec 8)", () => {
    const e = {
      ...base,
      salaryCurrency: "USD",
      countingRate: "300",
      incomes: [
        ...base.incomes,
        { kind: "opening" as const, currency: "USD", amountMinor: 50_000, toSavingsMinor: 0 },
      ],
      lent: [{ currency: "USD", amountMinor: 10_000 }],
    };
    // Rs 300,000 + $400 at 300.
    expect(freeMoney(e)).toBe(30_000_000 + 12_000_000);
  });
});

describe("Got it back and Borrow are split like extra income (spec 9)", () => {
  const base = {
    spendingCurrency: "LKR",
    expectedSalaryOn: "2026-12-25",
    incomes: [
      { kind: "salary" as const, currency: "LKR", amountMinor: 30_000_000, toSavingsMinor: 0 },
      { kind: "paid_back" as const, currency: "LKR", amountMinor: 500_000, toSavingsMinor: 200_000 },
      { kind: "borrowed" as const, currency: "LKR", amountMinor: 1_000_000, toSavingsMinor: 0 },
    ],
  };

  it("only the part not sent to savings is free money", () => {
    expect(freeMoney(base)).toBe(30_000_000 + 300_000 + 1_000_000);
  });
});

describe("checkPersonDebt (spec 9)", () => {
  const ok = { personName: "Nimal", direction: "lent", currency: "LKR", amountMinor: 500_000 };

  it("a name, a direction, one of the user's currencies and an amount", () => {
    expect(checkPersonDebt(ok, ctx)).toEqual([]);
    expect(checkPersonDebt({ ...ok, personName: "  " }, ctx)).toEqual(["name"]);
    expect(checkPersonDebt({ ...ok, personName: "x".repeat(PERSON_NAME_MAX + 1) }, ctx)).toEqual(["name"]);
    expect(checkPersonDebt({ ...ok, direction: "gift" }, ctx)).toEqual(["direction"]);
    expect(checkPersonDebt({ ...ok, currency: "EUR" }, ctx)).toEqual(["currency"]);
    expect(checkPersonDebt({ ...ok, amountMinor: 0 }, ctx)).toEqual(["amount"]);
    expect(checkPersonDebt({ ...ok, amountMinor: 1.5 }, ctx)).toEqual(["amount"]);
  });

  it("either of a two-currency user's currencies (spec 8)", () => {
    expect(checkPersonDebt({ ...ok, currency: "USD" }, two)).toEqual([]);
    expect(checkPersonDebt({ ...ok, currency: "USD" }, ctx)).toEqual(["currency"]);
  });

  it("lent money has no split and no payback: it comes out of free money", () => {
    expect(checkPersonDebt({ ...ok, toSavingsMinor: 1 }, ctx)).toEqual(["to_savings"]);
    expect(checkPersonDebt({ ...ok, payback: { plannedMinor: 500_000, dueOn: "2026-12-01" } }, ctx)).toEqual([
      "payback_amount",
      "payback_on",
    ]);
  });

  it("borrowed money is split like extra income, savings at most the amount", () => {
    const b = { ...ok, direction: "borrowed" };
    expect(checkPersonDebt({ ...b, toSavingsMinor: 500_000 }, ctx)).toEqual([]);
    expect(checkPersonDebt({ ...b, toSavingsMinor: 500_001 }, ctx)).toEqual(["to_savings"]);
    expect(checkPersonDebt({ ...b, toSavingsMinor: -1 }, ctx)).toEqual(["to_savings"]);
  });

  it("the payback is at most what was borrowed, due in this cycle or later", () => {
    const b = { ...ok, direction: "borrowed" };
    expect(checkPersonDebt({ ...b, payback: { plannedMinor: 500_000, dueOn: "2027-01-10" } }, ctx)).toEqual(
      [],
    );
    expect(checkPersonDebt({ ...b, payback: { plannedMinor: 500_001, dueOn: "2026-12-01" } }, ctx)).toEqual([
      "payback_amount",
    ]);
    expect(checkPersonDebt({ ...b, payback: { plannedMinor: 500_000, dueOn: "2026-11-24" } }, ctx)).toEqual([
      "payback_on",
    ]);
    expect(checkPersonDebt({ ...b, payback: { plannedMinor: 500_000, dueOn: "soon" } }, ctx)).toEqual([
      "payback_on",
    ]);
  });
});

describe("checkGotBack (spec 9)", () => {
  it("at most what is still owed, split to savings at most the amount", () => {
    const d = { ...lent, backMinor: 400_000 };
    expect(checkGotBack({ amountMinor: 600_000, toSavingsMinor: 600_000 }, d)).toEqual([]);
    expect(checkGotBack({ amountMinor: 600_001, toSavingsMinor: 0 }, d)).toEqual(["too_much"]);
    expect(checkGotBack({ amountMinor: 0, toSavingsMinor: 0 }, d)).toEqual(["amount"]);
    expect(checkGotBack({ amountMinor: 100, toSavingsMinor: 101 }, d)).toEqual(["to_savings"]);
  });

  it("only on money lent that is not closed", () => {
    const one = { amountMinor: 100, toSavingsMinor: 0 };
    expect(checkGotBack(one, borrowed)).toEqual(["entry"]);
    expect(checkGotBack(one, { ...lent, settledOn: "2026-11-30" })).toContain("entry");
  });
});

describe("paybacks on money borrowed (spec 9)", () => {
  it("a new payback is filled with what is owed past the open paybacks", () => {
    expect(paybackFillMinor(1_000_000, 300_000)).toBe(700_000);
    expect(paybackFillMinor(1_000_000, 1_200_000)).toBe(0);
  });

  it("at most that, due in this cycle or later", () => {
    const at = { cycleStartedOn: "2026-11-25", setAsideMinor: 300_000 };
    expect(checkPayback({ plannedMinor: 700_000, dueOn: "2026-12-10" }, borrowed, at)).toEqual([]);
    expect(checkPayback({ plannedMinor: 700_001, dueOn: "2026-12-10" }, borrowed, at)).toEqual(["too_much"]);
    expect(checkPayback({ plannedMinor: 0, dueOn: "2026-12-10" }, borrowed, at)).toEqual(["amount"]);
    expect(checkPayback({ plannedMinor: 100, dueOn: "2026-11-24" }, borrowed, at)).toEqual(["due_on"]);
  });

  it("only on money borrowed that is not closed", () => {
    const at = { cycleStartedOn: "2026-11-25", setAsideMinor: 0 };
    expect(checkPayback({ plannedMinor: 100, dueOn: "2026-12-10" }, lent, at)).toEqual(["entry"]);
    expect(
      checkPayback({ plannedMinor: 100, dueOn: "2026-12-10" }, { ...borrowed, settledOn: "2026-12-01" }, at),
    ).toContain("entry");
  });

  it("is named after the person", () => {
    expect(paybackName(" Nimal ")).toBe("Pay back Nimal");
  });
});

describe("checkPersonChange: fix an entry in place (SAB-122)", () => {
  const at = { cycleStartedOn: "2026-11-25", today: "2026-12-20" };
  const change = { personName: "Nimal", amountMinor: 300_000, madeOn: "2026-12-19", backBy: null };

  it("a lent entry paid back in full can grow: the rest is owed again", () => {
    const old = { ...lent, amountMinor: 30_000, backMinor: 30_000 };
    expect(checkPersonChange(change, old, at)).toEqual([]);
    expect(debtProgress({ ...old, amountMinor: 300_000 })).toEqual({ owedMinor: 270_000, closed: false });
  });

  it("the amount can't go below what has already come back", () => {
    const old = { ...lent, amountMinor: 300_000, backMinor: 100_000 };
    expect(checkPersonChange({ ...change, amountMinor: 99_999 }, old, at)).toEqual(["too_low"]);
    expect(checkPersonChange({ ...change, amountMinor: 100_000 }, old, at)).toEqual([]);
  });

  it("borrowed: not below what is paid back plus what open paybacks set aside", () => {
    const old = { ...borrowed, amountMinor: 300_000, backMinor: 50_000 };
    const more = { ...at, setAsideMinor: 100_000 };
    expect(checkPersonChange({ ...change, amountMinor: 149_999 }, old, more)).toEqual(["too_low"]);
    expect(checkPersonChange({ ...change, amountMinor: 150_000 }, old, more)).toEqual([]);
  });

  it("borrowed: the part sent to savings stays at most the amount", () => {
    const old = { ...borrowed, amountMinor: 300_000 };
    expect(
      checkPersonChange({ ...change, amountMinor: 100_000 }, old, { ...at, toSavingsMinor: 120_000 }),
    ).toEqual(["to_savings"]);
  });

  it("a name and a whole amount", () => {
    expect(checkPersonChange({ ...change, personName: " ", amountMinor: 0 }, lent, at)).toEqual([
      "name",
      "amount",
    ]);
  });

  it("its day is in this cycle and not after today", () => {
    expect(checkPersonChange({ ...change, madeOn: "2026-11-24" }, lent, at)).toEqual(["made_on"]);
    expect(checkPersonChange({ ...change, madeOn: "2026-12-21" }, lent, at)).toEqual(["made_on"]);
    expect(checkPersonChange({ ...change, madeOn: "2026-11-25" }, lent, at)).toEqual([]);
  });

  it("only money lent has a back-by date", () => {
    expect(checkPersonChange({ ...change, backBy: "2026-12-30" }, lent, at)).toEqual([]);
    expect(checkPersonChange({ ...change, backBy: "2026-12-30" }, borrowed, at)).toEqual(["back_by"]);
  });
});

describe("checkGotBackChange: fix a Got it back in place (SAB-122)", () => {
  const lent = { direction: "lent" as const, amountMinor: 300_000, backMinor: 300_000, settledOn: null };
  const old = { amountMinor: 300_000, keptMinor: 0 };

  it("keeps the amount and moves only the place", () => {
    expect(checkGotBackChange({ amountMinor: 300_000, toSavingsMinor: 0 }, lent, old)).toEqual([]);
  });

  it("can be lower, never more than owed without it", () => {
    expect(checkGotBackChange({ amountMinor: 100_000, toSavingsMinor: 0 }, lent, old)).toEqual([]);
    expect(checkGotBackChange({ amountMinor: 300_001, toSavingsMinor: 0 }, lent, old)).toEqual(["too_much"]);
    // Other money back still counts: 100,000 more owed after this row's 200,000.
    const more = { ...lent, amountMinor: 400_000, backMinor: 300_000 };
    expect(
      checkGotBackChange({ amountMinor: 300_000, toSavingsMinor: 0 }, more, {
        amountMinor: 200_000,
        keptMinor: 0,
      }),
    ).toEqual([]);
  });

  it("savings part within the amount; the part kept for a payback stays and must still fit", () => {
    expect(checkGotBackChange({ amountMinor: 100_000, toSavingsMinor: 100_001 }, lent, old)).toEqual([
      "to_savings",
    ]);
    const kept = { amountMinor: 300_000, keptMinor: 200_000 };
    expect(checkGotBackChange({ amountMinor: 300_000, toSavingsMinor: 100_000 }, lent, kept)).toEqual([]);
    expect(checkGotBackChange({ amountMinor: 300_000, toSavingsMinor: 100_001 }, lent, kept)).toEqual([
      "keep",
    ]);
  });

  it("not on a settled entry", () => {
    expect(
      checkGotBackChange(
        { amountMinor: 300_000, toSavingsMinor: 0 },
        { ...lent, settledOn: "2030-01-02" },
        old,
      ),
    ).toEqual(["entry"]);
  });
});

describe("one row per person (SAB-149)", () => {
  const entry = (
    personName: string,
    over: Partial<typeof lent | typeof borrowed> & { currency?: string } = {},
  ) => ({
    ...lent,
    currency: "LKR",
    ...over,
    personName,
  });

  it("the same name is one person; the total adds what is still owed", () => {
    const a = entry("Nimal");
    const b = entry("Kamal", { amountMinor: 300_000 });
    const c = entry("Nimal", { amountMinor: 500_000, backMinor: 100_000 });
    expect(byPerson([a, b, c])).toEqual([
      {
        name: "Nimal",
        open: [a, c],
        finished: [],
        totals: [{ direction: "lent", currency: "LKR", owedMinor: 1_400_000 }],
      },
      {
        name: "Kamal",
        open: [b],
        finished: [],
        totals: [{ direction: "lent", currency: "LKR", owedMinor: 300_000 }],
      },
    ]);
  });

  it("paid back or settled ones are finished and add nothing", () => {
    const paid = entry("Nimal", { backMinor: 1_000_000 });
    const settled = { ...entry("Nimal"), settledOn: "2026-11-26" };
    const open = entry("Nimal", { amountMinor: 200_000 });
    expect(byPerson([paid, settled, open])).toEqual([
      {
        name: "Nimal",
        open: [open],
        finished: [paid, settled],
        totals: [{ direction: "lent", currency: "LKR", owedMinor: 200_000 }],
      },
    ]);
  });

  it("people with everything finished come last, whatever is older", () => {
    const done = entry("Kamal", { backMinor: 1_000_000 });
    expect(byPerson([done, entry("Nimal")]).map((g) => g.name)).toEqual(["Nimal", "Kamal"]);
  });

  it("both ways are never taken off each other, and two currencies never added", () => {
    expect(
      owedTotals([
        entry("Nimal", borrowed),
        entry("Nimal", { amountMinor: 300_000 }),
        entry("Nimal", { amountMinor: 5_000, currency: "USD" }),
        entry("Nimal", { amountMinor: 200_000 }),
      ]),
    ).toEqual([
      { direction: "lent", currency: "LKR", owedMinor: 500_000 },
      { direction: "lent", currency: "USD", owedMinor: 5_000 },
      { direction: "borrowed", currency: "LKR", owedMinor: 1_000_000 },
    ]);
  });

  it("the people's totals add up to the whole list's", () => {
    const all = [
      entry("A"),
      entry("B", borrowed),
      entry("A", { backMinor: 1 }),
      entry("C", { currency: "USD" }),
    ];
    const sum = (ts: { owedMinor: number }[]) => ts.reduce((t, x) => t + x.owedMinor, 0);
    expect(byPerson(all).reduce((t, g) => t + sum(g.totals), 0)).toBe(sum(owedTotals(all)));
  });

  it.each([
    ["Dilini Perera", "dilini p", true],
    ["Dilan", "dilan k", true],
    ["Nimal", "nimal ", true],
    ["Nimal  Perera", "nimal perera", true],
    ["Nimal Perera", "Nimal Silva", false],
    ["Nimal", "Nima", false],
    ["Nimal", "Kamal", false],
    ["", "Nimal", false],
  ])("%s and %s look alike: %s", (a, b, alike) => {
    expect(namesLookAlike(a, b)).toBe(alike);
    expect(namesLookAlike(b, a)).toBe(alike);
  });

  // Each entry's id is its place in the list: "0", "1", …
  const asks = (entries: ReturnType<typeof entry>[], no?: [string, string][]) =>
    samePersonAsks(byPerson(entries.map((d, i) => ({ ...d, id: `${i}` }))), no).map((x) => [
      x.other.name,
      x.keep.name,
    ]);

  it("asks about names that look alike; the name used more stays, then the one with capitals", () => {
    expect(asks([entry("dilini p"), entry("Dilini Perera"), entry("Kamal")])).toEqual([
      ["dilini p", "Dilini Perera"],
    ]);
    expect(asks([entry("Dilan"), entry("dilan k"), entry("dilan k")])).toEqual([["Dilan", "dilan k"]]);
  });

  it("asks nothing after a No, whichever way round, or when both have nothing open", () => {
    const two = [entry("dilini p"), entry("Dilini Perera")];
    expect(asks(two, [["0", "1"]])).toEqual([]);
    expect(asks(two, [["1", "0"]])).toEqual([]);
    expect(asks(two.map((d) => ({ ...d, backMinor: 1_000_000 })))).toEqual([]);
  });

  it("each person is in one question at a time", () => {
    expect(asks([entry("Dilan"), entry("dilan"), entry("dilan k")])).toHaveLength(1);
  });
});
