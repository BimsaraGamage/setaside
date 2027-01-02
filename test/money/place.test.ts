import { describe, expect, it } from "vitest";
import {
  appCountsMinor,
  type CardEntry,
  type CycleEntries,
  checkPlace,
  freeHeldMinor,
  freeMoney,
  gapFrom,
  isAlertBelow,
  isPlaceBalance,
  type PlaceEntry,
  placesSay,
  placesView,
  savingsNotInPlacesMinor,
} from "../../src/money";

// Places (spec 6 "Where my money is", ticket SAB-50). Each case names the rule it checks (spec 16).

const SALARY = "2026-12-25";

/** Rs 100,000 held, Rs 30,000 rent set aside, a Rs 10,000 pot with Rs 4,000 spent: free money Rs 60,000. */
const one: CycleEntries = {
  spendingCurrency: "LKR",
  startedOn: "2026-11-25",
  expectedSalaryOn: SALARY,
  incomes: [
    {
      kind: "opening",
      currency: "LKR",
      amountMinor: 10_000_000,
      toSavingsMinor: 0,
      receivedOn: "2026-11-25",
    },
  ],
  commitments: [{ dueOn: "2026-12-20", currency: "LKR", plannedMinor: 3_000_000, state: "open" }],
  pots: [{ id: "food", currency: "LKR", amountMinor: 1_000_000, archived: false }],
  spends: [{ spentOn: "2026-11-26", currency: "LKR", amountMinor: 400_000, potId: "food" }],
};

/** $1,000 and Rs 10,000 held, Rs 300 a dollar. */
const two: CycleEntries = {
  spendingCurrency: "LKR",
  salaryCurrency: "USD",
  countingRate: "300",
  reserveRate: "300",
  startedOn: "2026-11-25",
  expectedSalaryOn: SALARY,
  incomes: [
    { kind: "salary", currency: "USD", amountMinor: 100_000, toSavingsMinor: 0, receivedOn: "2026-11-25" },
    { kind: "opening", currency: "LKR", amountMinor: 1_000_000, toSavingsMinor: 0, receivedOn: "2026-11-25" },
  ],
  spends: [],
};

const place = (
  id: string,
  balanceMinor: number | null,
  more: Partial<PlaceEntry> = {},
): PlaceEntry & { name: string } => ({
  id,
  name: id,
  currency: "LKR",
  kind: "spending",
  archived: false,
  balanceMinor,
  ...more,
});

const view = (places: PlaceEntry[], entries = one, more: { savings?: never[]; cards?: CardEntry[] } = {}) =>
  placesView(places, { entries, savings: more.savings ?? [], cards: more.cards ?? [] });

describe("a place (spec 6)", () => {
  it("needs a name, one of the user's currencies and a kind", () => {
    const ctx = { spendingCurrency: "LKR", salaryCurrency: "USD" };
    expect(checkPlace({ name: "Lotus Bank", currency: "LKR", kind: "spending" }, ctx)).toEqual([]);
    expect(checkPlace({ name: "Dollar account", currency: "USD", kind: "kept" }, ctx)).toEqual([]);
    expect(checkPlace({ name: "  ", currency: "LKR", kind: "spending" }, ctx)).toEqual(["name"]);
    expect(checkPlace({ name: "x".repeat(41), currency: "LKR", kind: "spending" }, ctx)).toEqual(["name"]);
    expect(checkPlace({ name: "Euro", currency: "EUR", kind: "spending" }, ctx)).toEqual(["currency"]);
    expect(checkPlace({ name: "Safe", currency: "LKR", kind: "vault" }, ctx)).toEqual(["kind"]);
  });

  it("holds a balance of zero or more, in whole minor units", () => {
    expect(isPlaceBalance(0)).toBe(true);
    expect(isPlaceBalance(4_800_000)).toBe(true);
    expect(isPlaceBalance(-1)).toBe(false);
    expect(isPlaceBalance(10.5)).toBe(false);
    expect(isPlaceBalance(Number.NaN)).toBe(false);
  });

  it("alerts below a level above zero, in whole minor units, or not at all (SAB-102)", () => {
    expect(isAlertBelow(null)).toBe(true);
    expect(isAlertBelow(100_000)).toBe(true);
    expect(isAlertBelow(0)).toBe(false);
    expect(isAlertBelow(-1)).toBe(false);
    expect(isAlertBelow(10.5)).toBe(false);
  });
});

describe("what the app counts in one currency (spec 6)", () => {
  it("is free money + still set aside + what is left in the pots", () => {
    // 60,000 free + 30,000 rent + 6,000 left in the pot: the Rs 96,000 actually still held.
    expect(appCountsMinor({ entries: one, savings: [], cards: [] }, "LKR")).toBe(9_600_000);
  });

  it("adds savings and the money held for card balances", () => {
    const entries: CycleEntries = {
      ...one,
      spends: [
        ...one.spends,
        { spentOn: "2026-11-27", currency: "LKR", amountMinor: 500_000, cardId: "visa" },
      ],
    };
    const cards: CardEntry[] = [{ id: "visa", currency: "LKR", archived: false, earlierMinor: 200_000 }];
    const savings = [{ currency: "LKR", amountMinor: 2_500_000 }];
    // The card spend is out of free money but still in the bank: 55,000 + 30,000 + 6,000 + 7,000 held + 25,000 saved.
    expect(appCountsMinor({ entries, savings, cards }, "LKR")).toBe(12_300_000);
  });

  it("counts each currency apart, a rupee shortfall too", () => {
    const entries: CycleEntries = {
      ...two,
      commitments: [{ dueOn: "2026-12-20", currency: "LKR", plannedMinor: 4_000_000, state: "open" }],
    };
    // Rs 10,000 are held (all of it, and more, set aside); the dollars are all still there.
    expect(appCountsMinor({ entries, savings: [], cards: [] }, "LKR")).toBe(1_000_000);
    expect(appCountsMinor({ entries, savings: [], cards: [] }, "USD")).toBe(100_000);
  });
});

describe("free money held in each currency (spec 6, 8)", () => {
  it("is free money itself with one currency", () => {
    expect(freeHeldMinor(one, "LKR")).toBe(freeMoney(one));
    expect(freeHeldMinor(one, "USD")).toBe(0);
  });

  it("is each currency's own free money while the rupees cover the rupee set-asides", () => {
    expect(freeHeldMinor(two, "LKR")).toBe(1_000_000);
    expect(freeHeldMinor(two, "USD")).toBe(100_000);
  });

  it("takes the dollars reserved for rupee set-asides out of the free dollars", () => {
    const entries: CycleEntries = {
      ...two,
      commitments: [{ dueOn: "2026-12-20", currency: "LKR", plannedMinor: 4_000_000, state: "open" }],
    };
    // Rs 30,000 short: $100 reserved at Rs 300; no rupees are free.
    expect(freeHeldMinor(entries, "LKR")).toBe(0);
    expect(freeHeldMinor(entries, "USD")).toBe(90_000);
    expect(freeMoney(entries)).toBe(27_000_000);
  });
});

describe("where my money is (spec 6)", () => {
  it("shows each place's balance and the total", () => {
    const v = view([place("Lotus", 4_800_000), place("In hand", 1_200_000)]);
    expect(v.lines.map((l) => [l.place.id, l.balanceMinor])).toEqual([
      ["Lotus", 4_800_000],
      ["In hand", 1_200_000],
    ]);
    expect(v.totals).toEqual([
      expect.objectContaining({ currency: "LKR", totalMinor: 6_000_000, appMinor: 9_600_000 }),
    ]);
    expect(v.totalCountedMinor).toBe(6_000_000);
  });

  it("shares free money out: For spending places first, in list order, each up to its balance", () => {
    // Free money Rs 60,000.
    const v = view([
      place("Kept", 5_000_000, { kind: "kept" }),
      place("In hand", 1_200_000),
      place("Lotus", 4_000_000),
    ]);
    const can = Object.fromEntries(v.lines.map((l) => [l.place.id, l.canSpendMinor]));
    expect(can).toEqual({ "In hand": 1_200_000, Lotus: 4_000_000, Kept: 800_000 });
  });

  it("gives a place nothing once free money is shared out", () => {
    const v = view([place("In hand", 7_000_000), place("Lotus", 4_000_000)]);
    expect(v.lines.map((l) => l.canSpendMinor)).toEqual([6_000_000, 0]);
  });

  it("the parts add up to free money when the places hold what the app counts", () => {
    const v = view([place("In hand", 2_600_000), place("Bank", 7_000_000, { kind: "kept" })]);
    expect(v.lines.reduce((sum, l) => sum + l.canSpendMinor, 0)).toBe(freeMoney(one));
    expect(v.totals[0]?.differenceMinor).toBe(0);
  });

  it("shares nothing while free money is at zero or below", () => {
    const over: CycleEntries = {
      ...one,
      spends: [...one.spends, { spentOn: "2026-11-27", currency: "LKR", amountMinor: 7_000_000 }],
    };
    expect(view([place("In hand", 500_000)], over).lines[0]?.canSpendMinor).toBe(0);
  });

  it("says how far the places are from what the app counts", () => {
    // The app counts Rs 96,000.
    expect(view([place("Bank", 9_280_000)]).totals[0]?.differenceMinor).toBe(-320_000);
    expect(view([place("Bank", 10_000_000)]).totals[0]?.differenceMinor).toBe(400_000);
  });

  it("leaves the difference out while a place has no balance yet", () => {
    const v = view([place("Bank", 9_000_000), place("In hand", null)]);
    expect(v.lines[1]).toMatchObject({ balanceMinor: null, canSpendMinor: 0 });
    expect(v.totals[0]).toMatchObject({ totalMinor: 9_000_000, differenceMinor: null });
  });

  it("leaves places not in use out of everything but the list", () => {
    const v = view([place("Old bank", 5_000_000, { archived: true }), place("In hand", 1_000_000)]);
    expect(v.lines.map((l) => l.place.id)).toEqual(["In hand"]);
    expect(v.notInUse.map((p) => p.id)).toEqual(["Old bank"]);
    expect(v.totals[0]?.totalMinor).toBe(1_000_000);
  });

  it("is empty with no places", () => {
    expect(view([])).toEqual({ lines: [], notInUse: [], totals: [], totalCountedMinor: 0 });
  });
});

describe("a dollar place (spec 6, 8)", () => {
  const places = [place("In hand", 1_000_000), place("Dollar account", 42_033, { currency: "USD" })];

  it("shows its balance in rupees at the counting rate, rounded down", () => {
    const v = view(places, { ...two, countingRate: "302.57" });
    // $420.33 × 302.57 = Rs 127,179.2481.
    expect(v.lines[1]).toMatchObject({ balanceMinor: 42_033, countedMinor: 12_717_924 });
    expect(v.lines[0]?.countedMinor).toBeNull();
  });

  it("shows no rupees without a counting rate", () => {
    const v = view(places, { ...two, countingRate: null, reserveRate: null });
    expect(v.lines[1]).toMatchObject({
      balanceMinor: 42_033,
      countedMinor: null,
      canSpendCountedMinor: null,
    });
    expect(v.totalCountedMinor).toBe(1_000_000);
  });

  it("shares the free dollars among the dollar places, and counts them in rupees", () => {
    const v = view(places, two);
    // $1,000 free, $420.33 in the place: all of it can be spent.
    expect(v.lines[1]).toMatchObject({ canSpendMinor: 42_033, canSpendCountedMinor: 12_609_900 });
    expect(v.lines[0]).toMatchObject({ canSpendMinor: 1_000_000, canSpendCountedMinor: null });
  });

  it("holds back the dollars reserved for rupee set-asides", () => {
    const entries: CycleEntries = {
      ...two,
      incomes: [
        { kind: "salary", currency: "USD", amountMinor: 50_000, toSavingsMinor: 0, receivedOn: "2026-11-25" },
        {
          kind: "opening",
          currency: "LKR",
          amountMinor: 1_000_000,
          toSavingsMinor: 0,
          receivedOn: "2026-11-25",
        },
      ],
      commitments: [{ dueOn: "2026-12-20", currency: "LKR", plannedMinor: 4_000_000, state: "open" }],
    };
    // Rs 30,000 short → $100 reserved; $400 free. No rupees are free.
    const v = view(places, entries);
    expect(v.lines[0]?.canSpendMinor).toBe(0);
    expect(v.lines[1]).toMatchObject({ canSpendMinor: 40_000, canSpendCountedMinor: 12_000_000 });
  });

  it("totals each currency, and all of it in rupees", () => {
    const v = view(places, two);
    expect(v.totals.map((t) => [t.currency, t.totalMinor, t.differenceMinor])).toEqual([
      ["LKR", 1_000_000, 0],
      ["USD", 42_033, -57_967],
    ]);
    // Rs 10,000 + $420.33 at Rs 300.
    expect(v.totalCountedMinor).toBe(1_000_000 + 12_609_900);
  });
});

describe("the difference with rupees short, covered from the dollars (spec 6, 8)", () => {
  /** Rs 10,000 and $1,000 held, Rs 40,000 rent: Rs 30,000 short, $100 reserved at Rs 300. */
  const short: CycleEntries = {
    ...two,
    commitments: [{ dueOn: "2026-12-20", currency: "LKR", plannedMinor: 4_000_000, state: "open" }],
  };
  const diffs = (lkr: number | null, usd: number | null, entries = short) =>
    view([place("Bank", lkr), place("Dollar account", usd, { currency: "USD" })], entries).totals.map((t) => [
      t.currency,
      t.appMinor,
      t.differenceMinor,
    ]);

  it("matches while the reserved dollars are still dollars", () => {
    expect(diffs(1_000_000, 100_000)).toEqual([
      ["LKR", 1_000_000, 0],
      ["USD", 100_000, 0],
    ]);
  });

  it("matches once the reserved dollars were changed into rupees and not entered", () => {
    expect(diffs(4_000_000, 90_000)).toEqual([
      ["LKR", 4_000_000, 0],
      ["USD", 90_000, 0],
    ]);
  });

  it("matches with part of them changed", () => {
    expect(diffs(2_500_000, 95_000)).toEqual([
      ["LKR", 2_500_000, 0],
      ["USD", 95_000, 0],
    ]);
  });

  it("takes no more than the reserved dollars as changed", () => {
    expect(diffs(4_000_000, 80_000)).toEqual([
      ["LKR", 4_000_000, 0],
      ["USD", 90_000, -10_000],
    ]);
  });

  it("still shows dollars gone missing with no rupees for them, on the rupee side", () => {
    expect(diffs(1_000_000, 90_000)).toEqual([
      ["LKR", 4_000_000, -3_000_000],
      ["USD", 90_000, 0],
    ]);
  });

  it("moves nothing while a dollar place has no balance", () => {
    expect(diffs(4_000_000, null)).toEqual([
      ["LKR", 1_000_000, 3_000_000],
      ["USD", 100_000, null],
    ]);
  });

  it("covers the whole shortfall exactly at a reserve rate with decimals", () => {
    // Rs 30,000 short at Rs 323.33: $92.79 reserved (rounded up); all of it changed covers the Rs 30,000.
    const entries = { ...short, countingRate: "323.33", reserveRate: "323.33" };
    expect(diffs(4_000_000, 100_000 - 9_279, entries)).toEqual([
      ["LKR", 4_000_000, 0],
      ["USD", 100_000 - 9_279, 0],
    ]);
  });
});

describe("can the places cover what is set aside (spec 6, SAB-113)", () => {
  const cards: CardEntry[] = [{ id: "visa", currency: "LKR", archived: false, earlierMinor: 700_000 }];
  const savings = [{ currency: "LKR", amountMinor: 2_500_000 }];
  const held = (places: PlaceEntry[]) => placesView(places, { entries: one, savings, cards });

  it("lists what is set aside: bills still to pay, pots left, held for cards, savings", () => {
    // Rent Rs 30,000, pot Rs 6,000 left, card Rs 7,000, saved Rs 25,000.
    expect(held([place("Bank", 10_000_000)]).totals[0]?.setAside).toEqual({
      billsMinor: 3_000_000,
      potsMinor: 600_000,
      cardsMinor: 700_000,
      savingsMinor: 2_500_000,
    });
  });

  it("says what is left in the places once all of it is paid", () => {
    // Rs 100,000 held less Rs 68,000 set aside.
    expect(held([place("Bank", 10_000_000)]).totals[0]?.afterMinor).toBe(3_200_000);
    // Rs 60,000 held: Rs 8,000 short.
    expect(held([place("Bank", 6_000_000)]).totals[0]?.afterMinor).toBe(-800_000);
  });

  it("waits for every place's balance, like the difference", () => {
    expect(held([place("Bank", 10_000_000), place("In hand", null)]).totals[0]?.afterMinor).toBeNull();
  });

  it("counts each currency apart", () => {
    const entries: CycleEntries = {
      ...two,
      commitments: [{ dueOn: "2026-12-20", currency: "USD", plannedMinor: 30_000, state: "open" }],
    };
    const v = placesView([place("Dollars", 100_000, { currency: "USD" }), place("Bank", 1_000_000)], {
      entries,
      savings: [],
      cards: [],
    });
    expect(v.totals.map((t) => [t.currency, t.setAside.billsMinor, t.afterMinor])).toEqual([
      ["LKR", 0, 1_000_000],
      ["USD", 30_000, 70_000],
    ]);
  });
});

describe("savings the places do not hold (spec 5, 6, SAB-136)", () => {
  const saved = (amountMinor: number, currency = "LKR") => [{ currency, amountMinor }];
  const missing = (
    places: PlaceEntry[],
    entries: CycleEntries,
    savings: { currency: string; amountMinor: number }[],
    currency = "LKR",
  ) => savingsNotInPlacesMinor(placesView(places, { entries, savings, cards: [] }).totals, currency, entries);
  const holds = (entries: CycleEntries, savings: { currency: string; amountMinor: number }[], c = "LKR") =>
    appCountsMinor({ entries, savings, cards: [] }, c);
  const app = holds(one, saved(5_000_000));
  const free = freeMoney(one);

  it("says nothing while the places match", () => {
    expect(missing([place("Bank", app)], one, saved(5_000_000))).toBe(0);
  });

  it("says nothing while free money can take what is missing: those are spends not entered", () => {
    expect(missing([place("Bank", app - free)], one, saved(5_000_000))).toBe(0);
  });

  it("past free money, the rest is missing from savings", () => {
    expect(missing([place("Bank", app - free - 500_000)], one, saved(5_000_000))).toBe(500_000);
  });

  it("is never more than savings", () => {
    expect(missing([place("Bank", 0)], one, saved(1_000_000))).toBe(1_000_000);
    expect(missing([place("Bank", 0)], one, [])).toBe(0);
  });

  it("does not blame savings for an overspend the app knows of", () => {
    // Rs 70,000 spent outside a pot: free money is below zero and the places match.
    const over: CycleEntries = {
      ...one,
      spends: [...one.spends, { spentOn: "2026-11-27", currency: "LKR", amountMinor: 7_000_000 }],
    };
    expect(freeMoney(over)).toBeLessThan(0);
    const count = holds(over, saved(5_000_000));
    expect(missing([place("Bank", count)], over, saved(5_000_000))).toBe(0);
    expect(missing([place("Bank", count - 200_000)], over, saved(5_000_000))).toBe(200_000);
  });

  it("says nothing while any place in use, of either currency, has no balance", () => {
    expect(missing([place("Bank", 0), place("Cash", null)], one, saved(5_000_000))).toBe(0);
    const places = [place("Bank", 0), place("Dollars", null, { currency: "USD" })];
    expect(missing(places, two, saved(5_000_000))).toBe(0);
  });

  it("a place no longer in use counts nowhere, and no place says nothing", () => {
    expect(missing([], one, saved(5_000_000))).toBe(0);
    const old = place("Old", null, { archived: true });
    expect(missing([place("Bank", app), old], one, saved(5_000_000))).toBe(0);
  });

  describe("with two currencies", () => {
    /** Rs 10,000 free, Rs 50,000 savings, $1,000 free at Rs 300. */
    const usd = (minor: number | null) => place("Dollars", minor, { currency: "USD" });

    it("dollars that can cover it count", () => {
      // Rs 60,000 missing: Rs 10,000 from the free rupees, the rest the free dollars can take.
      expect(missing([place("Bank", 0), usd(100_000)], two, saved(5_000_000))).toBe(0);
    });

    it("as far as they go", () => {
      // $100 left: Rs 30,000 of the Rs 50,000.
      expect(missing([place("Bank", 0), usd(10_000)], two, saved(5_000_000))).toBe(2_000_000);
    });

    it("free dollars in no place count too", () => {
      expect(missing([place("Bank", 0)], two, saved(5_000_000))).toBe(0);
    });

    it("rupees past what the app counts may be dollar savings changed and not entered", () => {
      const all = (lkr: number, dollars: number) =>
        missing([place("Bank", lkr), usd(dollars)], two, saved(50_000, "USD"), "USD");
      // $500 of savings gone; Rs 150,000 more in the rupee places covers it.
      expect(all(1_000_000 + 15_000_000, 0)).toBe(0);
      expect(all(0, 40_000)).toBe(10_000);
    });

    it("with no counting rate, says nothing when the other currency holds spare money", () => {
      const noRate = { ...two, countingRate: undefined, reserveRate: undefined };
      expect(missing([place("Bank", 0), usd(100_000)], noRate, saved(5_000_000))).toBe(0);
      expect(missing([place("Bank", 0), usd(0)], noRate, saved(5_000_000))).toBe(5_000_000);
    });
  });
});

describe("one gap, said the same on every screen (spec 6, SAB-151)", () => {
  const usd = (minor: number | null) => place("Dollars", minor, { currency: "USD" });
  const say = (
    places: PlaceEntry[],
    entries: CycleEntries = one,
    savings: { currency: string; amountMinor: number }[] = [],
  ) => placesSay(placesView(places, { entries, savings, cards: [] }).totals, entries);
  const saved = [{ currency: "LKR", amountMinor: 5_000_000 }];
  /** Rs 100,000 held less Rs 4,000 spent, and Rs 50,000 saved. */
  const app = appCountsMinor({ entries: one, savings: saved, cards: [] }, "LKR");

  it("matching places have nothing to find", () => {
    expect(say([place("Bank", app)], one, saved)).toEqual([
      {
        currency: "LKR",
        unset: false,
        gapMinor: 0,
        moreMinor: 0,
        savingsMinor: 0,
        leftMinor: freeMoney(one),
        keptMinor: 0,
        shortMinor: 0,
        dollarsMinor: null,
        partly: null,
        likelyChanged: false,
      },
    ]);
  });

  it("places holding less: that much to find, and what is left with it taken off", () => {
    const [t] = say([place("Bank", app - 650_000)], one, saved);
    expect(t).toMatchObject({ gapMinor: 650_000, savingsMinor: 0, leftMinor: freeMoney(one) - 650_000 });
    expect(t?.shortMinor).toBe(0);
  });

  it("past free money, the savings missing are a part of the gap, and are what is short", () => {
    const [t] = say([place("Bank", app - freeMoney(one) - 500_000)], one, saved);
    expect(t).toMatchObject({
      gapMinor: freeMoney(one) + 500_000,
      savingsMinor: 500_000,
      shortMinor: 500_000,
      leftMinor: 0,
    });
  });

  it("places holding more have nothing to find", () => {
    expect(say([place("Bank", app + 20_000)], one, saved)[0]).toMatchObject({
      gapMinor: 0,
      moreMinor: 20_000,
    });
  });

  it("an overspend the app knows of is short, not a gap", () => {
    const over: CycleEntries = {
      ...one,
      spends: [...one.spends, { spentOn: "2026-11-27", currency: "LKR", amountMinor: 7_000_000 }],
    };
    const count = appCountsMinor({ entries: over, savings: saved, cards: [] }, "LKR");
    expect(say([place("Bank", count)], over, saved)[0]).toMatchObject({
      gapMinor: 0,
      savingsMinor: 0,
      shortMinor: -freeMoney(over),
      dollarsMinor: null,
    });
  });

  it("a place with no balance: no amount at all, of either currency", () => {
    for (const t of say([place("Bank", 0), usd(null)], two, saved)) {
      expect(t).toMatchObject({
        unset: true,
        gapMinor: 0,
        moreMinor: 0,
        savingsMinor: 0,
        leftMinor: null,
        shortMinor: 0,
      });
    }
  });

  it("two currencies: each its own gap", () => {
    // Rs 10,000 and $1,000 counted.
    expect(say([place("Bank", 900_000), usd(80_000)], two).map((t) => [t.currency, t.gapMinor])).toEqual([
      ["LKR", 100_000],
      ["USD", 20_000],
    ]);
  });

  it("dollars missing with rupees over: likely changed and not entered", () => {
    const [lkr, dollars] = say([place("Bank", 4_000_000), usd(90_000)], two);
    expect(lkr).toMatchObject({ gapMinor: 0, moreMinor: 3_000_000, likelyChanged: false });
    expect(dollars).toMatchObject({ gapMinor: 10_000, likelyChanged: true });
  });

  it("rupees short that the dollars held cover: how many dollars", () => {
    // Rs 40,000 of rent on Rs 10,000: Rs 30,000 short, $100 at Rs 300.
    const rent: CycleEntries = {
      ...two,
      commitments: [{ dueOn: "2026-12-20", currency: "LKR", plannedMinor: 4_000_000, state: "open" }],
    };
    const [lkr, dollars] = say([place("Bank", 1_000_000), usd(100_000)], rent);
    expect(lkr).toMatchObject({ gapMinor: 0, shortMinor: 3_000_000, dollarsMinor: 10_000 });
    // The dollars kept for the rupees are not left over: $900 of the $1,000, as free money says.
    expect(dollars).toMatchObject({ gapMinor: 0, shortMinor: 0, keptMinor: 10_000, leftMinor: 90_000 });
    expect(lkr?.keptMinor).toBe(0);
    expect(lkr?.partly).toBeNull();
    // Not dollars enough in the app: short, and only partly covered.
    const more = { ...rent, commitments: [{ ...rent.commitments?.[0], plannedMinor: 90_000_000 }] };
    expect(say([place("Bank", 1_000_000), usd(100_000)], more as CycleEntries)[0]?.dollarsMinor).toBeNull();
  });

  describe("rupees short that the kept dollars cover only in part (SAB-218)", () => {
    /** Rs 340,000 of rent on Rs 10,000: Rs 330,000 short; the $1,000 covers Rs 300,000 at Rs 300. */
    const rent: CycleEntries = {
      ...two,
      commitments: [{ dueOn: "2026-12-20", currency: "LKR", plannedMinor: 34_000_000, state: "open" }],
    };

    it("says the part covered and the part really over, as Today counts it", () => {
      const [lkr] = say([place("Bank", 1_000_000), usd(100_000)], rent);
      expect(lkr).toMatchObject({ gapMinor: 0, shortMinor: 33_000_000, dollarsMinor: null });
      expect(lkr?.partly).toEqual({
        dollarsMinor: 100_000,
        coversMinor: 30_000_000,
        overMinor: -freeMoney(rent),
      });
    });

    it("dollars changed and not entered cover nothing more: what is over stays the same", () => {
      const half = say([place("Bank", 16_000_000), usd(50_000)], rent)[0];
      expect(half).toMatchObject({ gapMinor: 0, shortMinor: 18_000_000 });
      expect(half?.partly).toEqual({
        dollarsMinor: 50_000,
        coversMinor: 15_000_000,
        overMinor: -freeMoney(rent),
      });
      const all = say([place("Bank", 31_000_000), usd(0)], rent)[0];
      expect(all).toMatchObject({ gapMinor: 0, shortMinor: -freeMoney(rent), partly: null });
    });

    it("says nothing with money to find, with no rate, or with one currency", () => {
      expect(say([place("Bank", 900_000), usd(100_000)], rent)[0]?.partly).toBeNull();
      const noRate = { ...rent, countingRate: null, reserveRate: null } as unknown as CycleEntries;
      expect(say([place("Bank", 1_000_000), usd(100_000)], noRate)[0]?.partly).toBeNull();
      const over = { ...one, commitments: rent.commitments } as CycleEntries;
      expect(say([place("Bank", 9_600_000)], over)[0]).toMatchObject({ gapMinor: 0, partly: null });
    });
  });
});

describe("the typed balances that made the gap (spec 6, SAB-218)", () => {
  /** Set on `day`, `setByMinor` away from what the app had then. */
  const set = (name: string, day: number, setByMinor: number | null | undefined, more = {}) => ({
    name,
    currency: "LKR",
    archived: false,
    checkedAt: day as number | null,
    setByMinor,
    ...more,
  });
  const from = (places: ReturnType<typeof set>[], gapMinor: number, currency = "LKR") => {
    const g = gapFrom(places, currency, gapMinor);
    return { sets: g.sets.map((s) => [s.place.name, s.byMinor]), restMinor: g.restMinor };
  };
  const nothing = (restMinor: number) => ({ sets: [], restMinor });

  it("the newest one, typed lower by the whole gap: that place, not the one set longest ago", () => {
    expect(from([set("Bank", 1, 0), set("Cash", 9, -40_000)], 40_000)).toEqual({
      sets: [["Cash", -40_000]],
      restMinor: 0,
    });
  });

  it("lower by more than the gap (part of it entered since): still explains it", () => {
    expect(from([set("Cash", 9, -90_000)], 40_000)).toEqual({ sets: [["Cash", -90_000]], restMinor: 0 });
  });

  it("names no more than the gap needs", () => {
    expect(from([set("Bank", 1, -70_000), set("Cash", 9, -40_000)], 40_000).sets).toEqual([
      ["Cash", -40_000],
    ]);
  });

  it("several typed lower: all that make it, past one that matched", () => {
    expect(from([set("Bank", 7, -30_000), set("Tin", 8, 0), set("Cash", 9, -10_000)], 40_000)).toEqual({
      sets: [
        ["Cash", -10_000],
        ["Bank", -30_000],
      ],
      restMinor: 0,
    });
  });

  it("one higher, one lower (money moved between them): both, by what is left of the two", () => {
    expect(from([set("Bank", 8, -500_000), set("Cash", 9, 460_000)], 40_000)).toEqual({
      sets: [
        ["Cash", 460_000],
        ["Bank", -500_000],
      ],
      restMinor: 0,
    });
  });

  it("a part of it: that part, and the rest", () => {
    expect(from([set("Bank", 1, 20_000), set("Cash", 9, -30_000)], 40_000)).toEqual({
      sets: [["Cash", -30_000]],
      restMinor: 10_000,
    });
  });

  it("typed higher, or as the app had it: nothing explained", () => {
    expect(from([set("Cash", 9, 10_000)], 40_000)).toEqual(nothing(40_000));
    expect(from([set("Cash", 9, 0)], 40_000)).toEqual(nothing(40_000));
  });

  it("a first balance, or an older copy that does not know: nothing, and nothing before it", () => {
    for (const first of [null, undefined]) {
      expect(from([set("Bank", 8, -40_000), set("Cash", 9, first)], 40_000)).toEqual(nothing(40_000));
    }
  });

  it("only this currency's places in use with a balance; no gap, nothing", () => {
    const others = [
      set("Dollars", 9, -40_000, { currency: "USD" }),
      set("Old", 8, -40_000, { archived: true }),
      set("New", 0, null, { checkedAt: null }),
    ];
    expect(from(others, 40_000)).toEqual(nothing(40_000));
    expect(from([set("Cash", 9, -40_000)], 0)).toEqual(nothing(0));
  });
});
