import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type CycleEntries,
  type FreeCommitment,
  freeIn,
  freeMoney,
  type HeldEntries,
  type PlaceEntry,
  placesView,
  putToward,
} from "../../src/money";

// SAB-129 · What can go toward a set-aside now, and how it was worked out (spec 5, 6, 8).

const C = "LKR";
const D = "USD";
const TODAY = "2026-11-10";
const SALARY = "2026-11-25";

const base = (more: Partial<CycleEntries> = {}): CycleEntries => ({
  spendingCurrency: C,
  startedOn: "2026-11-01",
  expectedSalaryOn: SALARY,
  incomes: [{ kind: "salary", currency: C, amountMinor: 10_000_000, toSavingsMinor: 0 }],
  spends: [],
  ...more,
});
const bill = (plannedMinor: number, more: Partial<FreeCommitment> = {}): FreeCommitment => ({
  currency: C,
  plannedMinor,
  dueOn: "2026-11-20",
  state: "open",
  kind: "bill",
  ...more,
});
const two = (rupees: number, dollars: number, more: Partial<CycleEntries> = {}) =>
  base({
    salaryCurrency: D,
    countingRate: "300",
    reserveRate: "300",
    incomes: [
      { kind: "salary", currency: C, amountMinor: rupees, toSavingsMinor: 0 },
      { kind: "salary", currency: D, amountMinor: dollars, toSavingsMinor: 0 },
    ],
    ...more,
  });

/** By the app's count alone: no places. */
const movableNowMinor = (entries: CycleEntries, c: FreeCommitment) =>
  putToward({ entries, savings: [], cards: [] }, c, []).nowMinor;

describe("not enough on the Move page (putToward), by the app's count alone", () => {
  it("what is still to move, less what the set-asides are short", () => {
    const c = bill(5_000_000);
    // Rs 100,000 in, Rs 130,000 set aside: Rs 30,000 short.
    const e = base({ commitments: [c, bill(8_000_000)] });
    expect(movableNowMinor(e, c)).toBe(2_000_000);
    expect(movableNowMinor(base({ commitments: [c] }), c)).toBe(5_000_000);
    expect(movableNowMinor(base({ commitments: [c, bill(20_000_000)] }), c)).toBe(0);
  });

  it("a coming-up one has only what is kept for it and what is free", () => {
    const c = bill(5_000_000, { dueOn: "2026-12-05", keptMinor: 1_000_000 });
    // Rs 100,000 in, Rs 70,000 set aside, Rs 10,000 kept: Rs 20,000 free.
    expect(movableNowMinor(base({ commitments: [c, bill(7_000_000)] }), c)).toBe(3_000_000);
    expect(movableNowMinor(base({ commitments: [c] }), c)).toBe(5_000_000);
    // Rs 5,000 short: only half of what is kept is really there.
    expect(movableNowMinor(base({ commitments: [c, bill(9_500_000)] }), c)).toBe(500_000);
  });

  it("a rupee share is covered by the free dollars too", () => {
    const share = bill(3_600_000, { kind: "savings" });
    // Rs 36,000 share, no rupees: $100 covers Rs 30,000 of it; $200 all of it.
    expect(movableNowMinor(two(0, 100_00, { commitments: [share] }), share)).toBe(3_000_000);
    expect(movableNowMinor(two(0, 200_00, { commitments: [share] }), share)).toBe(3_600_000);
  });

  it("a dollar share leaves the dollars the rupee set-asides need", () => {
    const share = bill(250_00, { currency: D, kind: "savings" });
    // $300 in, $250 share; Rs 60,000 of bills with no rupees need $200: $100 can move.
    const e = two(0, 300_00, { commitments: [share, bill(6_000_000)] });
    expect(freeMoney(e)).toBeLessThan(0);
    expect(movableNowMinor(e, share)).toBe(100_00);
    // Rupees that cover part of the bills leave more: Rs 30,000 short needs $100.
    expect(movableNowMinor(two(3_000_000, 300_00, { commitments: [share, bill(6_000_000)] }), share)).toBe(
      200_00,
    );
    // Dollars short too ($200 in), or the bills need every dollar.
    expect(movableNowMinor(two(0, 200_00, { commitments: [share, bill(3_000_000)] }), share)).toBe(100_00);
    expect(movableNowMinor(two(0, 200_00, { commitments: [share, bill(9_000_000)] }), share)).toBe(0);
    // Enough for all of it.
    expect(movableNowMinor(two(0, 450_00, { commitments: [share, bill(6_000_000)] }), share)).toBe(250_00);
    // No rate to cover rupees at: none is known to be spare.
    const noRate = { ...e, countingRate: null, reserveRate: null };
    expect(movableNowMinor(noRate, share)).toBe(0);
  });

  it("moving what it says and keeping the rest for later leaves every other set-aside covered", async () => {
    const n = (max: number) => fc.integer({ min: 0, max });
    await fc.assert(
      fc.property(
        n(9_000_000),
        n(500_00),
        n(9_000_000),
        n(200_00),
        n(400_00),
        (rs, usd, rsBill, usdBill, want) => {
          const others = [bill(rsBill), bill(usdBill, { currency: D })];
          const share = bill(want, { currency: D, kind: "savings" });
          const can = movableNowMinor(two(rs, usd, { commitments: [...others, share] }), share);
          // Covered: no dollars past the dollars held, and rupees short covered by the rest. Rupees never cover dollars.
          const covered = (minor: number) => {
            const e = two(rs, usd, { commitments: [...others, bill(minor, { currency: D })] });
            return freeIn(e, D) >= 0 && freeMoney(e) >= 0;
          };
          if (can > 0) expect(covered(can)).toBe(true);
          // Nothing to offer: not even one whole dollar is spare, or all of a share smaller than that.
          if (can < want) expect(covered(can > 0 ? can + 1 : Math.min(want, 1_00))).toBe(false);
        },
      ),
    );
  });
});

describe("an amount too small to be worth a move (putToward, SAB-141)", () => {
  /** A dollar share, no rupees held, and a rupee bill that needs all but `spare` of the $300. */
  const spareOf = (spare: number, share: FreeCommitment) =>
    putToward(
      {
        entries: two(0, 300_00, { commitments: [share, bill((300_00 - spare) * 300)] }),
        savings: [],
        cards: [],
      },
      share,
      [],
    );
  const usdShare = (minor: number) => bill(minor, { currency: D, kind: "savings" });

  it("under one whole unit: nothing goes now, and all of the share stays", () => {
    const p = spareOf(5, usdShare(250_00));
    expect(p).toMatchObject({ nowMinor: 0, staysMinor: 250_00 });
    // The working still adds up to the few cents.
    expect(p.steps.reduce((t, s) => t + s.minor, 0)).toBe(5);
    expect(spareOf(99, usdShare(250_00)).nowMinor).toBe(0);
  });

  it("one whole unit or more: offered as it is", () => {
    expect(spareOf(1_00, usdShare(250_00)).nowMinor).toBe(1_00);
    expect(spareOf(1_05, usdShare(250_00)).nowMinor).toBe(1_05);
  });

  it("a few cents that finish the share: offered", () => {
    expect(spareOf(5, usdShare(5))).toMatchObject({ nowMinor: 5, staysMinor: 0 });
    expect(spareOf(5, usdShare(6)).nowMinor).toBe(0);
    const almost = { ...usdShare(250_00), payments: [{ amountMinor: 249_95, paidOn: TODAY, currency: D }] };
    expect(spareOf(249_95 + 5, almost as FreeCommitment)).toMatchObject({ stillMinor: 5, nowMinor: 5 });
  });

  it("the spending currency by the same rule", () => {
    const share = bill(5_000_000, { kind: "savings" });
    expect(movableNowMinor(base({ commitments: [share, bill(9_999_950)] }), share)).toBe(0);
    expect(movableNowMinor(base({ commitments: [share, bill(9_999_900)] }), share)).toBe(1_00);
  });
});

describe("against what the places really hold (putToward)", () => {
  const place = (currency: string, balanceMinor: number | null): PlaceEntry =>
    ({
      id: `${currency}-1`,
      name: currency,
      currency,
      kind: "spending",
      archived: false,
      balanceMinor,
    }) as PlaceEntry;
  const share = bill(250_00, { currency: D, kind: "savings" });
  const heldOf = (rupees: number, dollars: number, bills: FreeCommitment[]): HeldEntries => ({
    entries: two(rupees, dollars, { commitments: [share, ...bills] }),
    savings: [],
    cards: [],
  });
  const put = (held: HeldEntries, places: PlaceEntry[]) =>
    putToward(held, share, placesView(places, held).totals);

  it("each step adds up to what can go now", () => {
    // $300 and Rs 10,000 held, a $20 bill and a Rs 40,000 rent: Rs 30,000 short needs $100.
    const held = heldOf(1_000_000, 300_00, [bill(4_000_000), bill(20_00, { currency: D })]);
    const p = put(held, [place(D, 300_00), place(C, 1_000_000)]);
    expect(p).toMatchObject({ stillMinor: 250_00, nowMinor: 180_00, staysMinor: 70_00, countMinor: 0 });
    expect(p.fromPlaces).toBe(true);
    expect(p.steps).toEqual([
      { part: "held", minor: 300_00 },
      { part: "bills", minor: -20_00 },
      { part: "otherShort", minor: -100_00 },
    ]);
  });

  it("dollar savings stay out of it", () => {
    const held = heldOf(0, 300_00, []);
    held.entries.incomes.push({ kind: "extra", currency: D, amountMinor: 80_00, toSavingsMinor: 80_00 });
    held.savings = [{ currency: D, amountMinor: 80_00 } as HeldEntries["savings"][number]];
    const p = put(held, [place(D, 380_00)]);
    expect(p.steps).toEqual([
      { part: "held", minor: 380_00 },
      { part: "savings", minor: -80_00 },
    ]);
    expect(p.nowMinor).toBe(250_00);
  });

  it("places that hold less than the app counts: the lower number, in both currencies", () => {
    const held = heldOf(1_000_000, 300_00, []);
    expect(put(held, [place(D, 200_00), place(C, 1_000_000)]).nowMinor).toBe(200_00);
    // The rupee place holds Rs 1,000 of the Rs 10,000 counted, and the rent is Rs 10,000: Rs 9,000 needs $30.
    const rent = heldOf(1_000_000, 270_00, [bill(1_000_000)]);
    expect(put(rent, [place(D, 270_00), place(C, 100_000)]).nowMinor).toBe(240_00);
  });

  it("dollars already changed into the rupees the bills need are not taken twice", () => {
    // $300 in, Rs 30,000 short; $100 is now Rs 30,000 in the rupee place, not entered.
    const held = heldOf(0, 300_00, [bill(3_000_000)]);
    expect(put(held, [place(D, 200_00), place(C, 3_000_000)]).nowMinor).toBe(200_00);
    // Those rupees are nowhere: the bills still need $100 of the $200.
    expect(put(held, [place(D, 200_00), place(C, 0)]).nowMinor).toBe(100_00);
  });

  it("a place with no balance: the app's count, and nothing is said about the places", () => {
    const p = put(heldOf(0, 200_00, []), [place(D, null)]);
    expect(p).toMatchObject({ nowMinor: 200_00, fromPlaces: false, countMinor: 0 });
  });

  it("places that hold more: only what is counted can go, the rest is named", () => {
    const p = put(heldOf(0, 200_00, []), [place(D, 230_00)]);
    expect(p).toMatchObject({
      nowMinor: 200_00,
      staysMinor: 50_00,
      countMinor: 30_00,
      fromPlaces: false,
    });
    expect(p.steps[0]).toEqual({ part: "held", minor: 200_00 });
  });

  it("no rate while rupees are short: nothing is known to be spare", () => {
    const held = heldOf(0, 300_00, [bill(100_000)]);
    held.entries = { ...held.entries, countingRate: null, reserveRate: null };
    expect(put(held, [place(D, 300_00)])).toMatchObject({ nowMinor: 0, noRate: true });
  });

  it("the steps always add up, and the places never raise the number", async () => {
    const n = (max: number) => fc.integer({ min: 0, max });
    await fc.assert(
      fc.property(
        n(5_000_000),
        n(500_00),
        n(5_000_000),
        n(200_00),
        n(600_00),
        n(6_000_000),
        (rs, usd, rb, db, dp, rp) => {
          const held = heldOf(rs, usd, [bill(rb), bill(db, { currency: D })]);
          const p = put(held, [place(D, dp), place(C, rp)]);
          const sum = p.steps.reduce((t, s) => t + s.minor, 0);
          const can = Math.min(p.stillMinor, Math.max(0, sum));
          // Under a dollar that does not finish the share is not offered (SAB-141).
          expect(p.nowMinor).toBe(can < 1_00 && can < p.stillMinor ? 0 : can);
          expect(p.nowMinor + p.staysMinor).toBe(p.stillMinor);
          expect(p.nowMinor).toBeLessThanOrEqual(dp);
          expect(p.nowMinor).toBeLessThanOrEqual(putToward(held, share, []).nowMinor);
        },
      ),
    );
  });
});
