import { describe, expect, it } from "vitest";
import { type CardBillEntry, type CheckCard, type CheckSpend, cardCheck, isBankLeft } from "../../src/money";

// Made-up amounts only: the repo is public. Limit 200,000; before this cycle he owed 50,000.
const card = (o: Partial<CheckCard> = {}): CheckCard => ({
  id: "visa",
  earlierMinor: 50_000_00,
  limitMinor: 200_000_00,
  bankBefore: null,
  paidBefore: null,
  ...o,
});
let n = 0;
const spend = (rupees: number, spentOn: string, spentAt: string | null, o: Partial<CheckSpend> = {}) => ({
  id: `s${++n}`,
  cardId: "visa",
  currency: "LKR",
  amountMinor: rupees * 100,
  spentOn,
  spentAt,
  createdAt: n,
  ...o,
});
/** A spend saved from its message, with what the bank said was left. */
const told = (rupees: number, left: number, at: string, o: Partial<CheckSpend> = {}) =>
  spend(rupees, at.slice(0, 10), at.slice(11) || null, { bankLeftMinor: left * 100, bankLeftAt: at, ...o });
const bill = (rupees: number, paidOn: string): CardBillEntry => ({
  kind: "card_bill",
  cardId: "visa",
  currency: "LKR",
  dueOn: paidOn,
  plannedMinor: rupees * 100,
  state: "finished",
  payments: [{ amountMinor: rupees * 100, currency: "LKR", paidOn }],
});
const dates = { today: "2026-12-31", cycleStartedOn: "2026-12-20" };
const check = (spends: CheckSpend[], k = card(), bills: CardBillEntry[] = [], d = dates) =>
  cardCheck(k, spends, bills, d);
const same = (on = "2026-12-30") => ({ state: "same", on });
const differs = (rupees: number, on = "2026-12-30") => ({
  state: "differs",
  on,
  byMinor: rupees * 100,
  limitMinor: (200_000 + rupees) * 100,
});

describe("credit left against the bank's figure (SAB-212)", () => {
  it("never checked, also on a copy saved before this", () => {
    expect(check([spend(500, "2026-12-30", "10:00")])).toEqual({ state: "never" });
    expect(check([], { id: "visa", earlierMinor: 0, limitMinor: 1 })).toEqual({ state: "never" });
    expect(check([told(500, 1, "2026-12-30 10:00", { cardId: "amex" })])).toEqual({ state: "never" });
  });

  it("the message's own spend counts as before it, whatever day it was saved on", () => {
    expect(check([told(1000, 149_000, "2026-12-30 14:00")])).toEqual(same());
    expect(check([told(1000, 149_000, "2026-12-30 14:00", { spentOn: "2026-12-31" })])).toEqual(same());
  });

  it("what came after the message is taken off the bank's figure first", () => {
    const list = [told(1000, 149_000, "2026-12-30 14:00"), spend(700, "2026-12-30", "18:00")];
    expect(check([...list, spend(300, "2026-12-31", null)])).toEqual(same());
    expect(check(list, card(), [bill(20_000, "2026-12-31")])).toEqual(same());
  });

  it("differs: less, more, and settled by entering or deleting the spend, or by the limit it names", () => {
    const own = told(1000, 145_800, "2026-12-30 14:00");
    expect(check([own])).toEqual(differs(-3200));
    for (const missed of [
      spend(3200, "2026-12-28", "09:00"),
      spend(3200, "2026-12-30", "20:00"),
      spend(3200, "2026-12-30", null),
    ])
      expect(check([own, missed])).toEqual(same());
    expect(check([own], card({ limitMinor: 196_800_00 }))).toEqual(same());

    const twice = [told(1000, 149_000, "2026-12-30 14:00"), spend(900, "2026-12-29", "10:00")];
    expect(check(twice)).toEqual(differs(900));
    expect(check(twice.slice(0, 1))).toEqual(same());
  });

  it("two pasted together: the newest one's figure, both spends before it, in any order", () => {
    const fuel = told(1000, 149_000, "2026-12-30 14:10");
    const leaf = told(2000, 147_000, "2026-12-30 15:20");
    expect(check([fuel, leaf])).toEqual(same());
    expect(check([leaf, fuel])).toEqual(same());
  });

  it("an older message added later never replaces the newer figure", () => {
    const newer = told(2000, 147_000, "2026-12-30 15:20");
    const older = told(1000, 1, "2026-12-29 09:00");
    expect(check([newer, older])).toEqual(same());
  });

  it("a message with no time is not newer than one of that day with a time", () => {
    const timed = told(1000, 147_000, "2026-12-30 09:00");
    const untimed = told(2000, 1, "2026-12-30");
    expect(check([timed, untimed])).toEqual(same());
    expect(check([untimed, timed])).toEqual(same());
  });

  it("two of one day with no time: either may be the last one", () => {
    const a = told(1000, 149_000, "2026-12-30");
    const b = told(2000, 147_000, "2026-12-30");
    expect(check([a, b])).toEqual(same());
    expect(check([b, a])).toEqual(same());
    expect(
      check([
        { ...b, createdAt: 1 },
        { ...a, createdAt: 2 },
      ]),
    ).toEqual(same());
  });

  it("typed by hand before its message: no difference, whichever clock it got", () => {
    // Its own message was skipped; the next message's figure has it in.
    const byHand = spend(1000, "2026-12-30", "14:12");
    expect(check([byHand, told(500, 148_500, "2026-12-30 14:05")])).toEqual(same());
    expect(check([byHand, told(500, 148_500, "2026-12-30 16:00")])).toEqual(same());
  });

  it("saved twice: one difference, gone once one of them is deleted", () => {
    const own = told(1000, 149_000, "2026-12-30 14:00");
    const double = spend(1000, "2026-12-30", "13:58");
    expect(check([own, double])).toEqual(differs(1000));
    expect(check([own])).toEqual(same());
  });

  it("a bill payment the bank has not taken in yet is no difference; an old one is", () => {
    const own = told(1000, 149_000, "2026-12-30 14:00");
    for (const day of ["2026-12-27", "2026-12-30", "2026-12-31"])
      expect(check([own], card(), [bill(20_000, day)])).toEqual(same());
    expect(check([own], card(), [bill(20_000, "2026-12-26")])).toEqual(differs(-20_000));
    // The bank has taken it in.
    const seen = told(1000, 169_000, "2026-12-30 14:00");
    expect(check([seen], card(), [bill(20_000, "2026-12-30")])).toEqual(same());
  });

  it("a payment made right before the cycle started", () => {
    const own = told(1000, 149_000, "2026-12-20 14:00");
    const before = card({ earlierMinor: 30_000_00, paidBefore: { minor: 20_000_00, on: "2026-12-19" } });
    expect(check([own], before)).toEqual(same("2026-12-20"));
  });

  it("old after 14 days, not on the 14th", () => {
    const own = told(1000, 1, "2026-12-20 14:00");
    const at = (today: string) => check([own], card(), [], { ...dates, today });
    expect(at("2027-01-03")).toMatchObject({ state: "differs" });
    expect(at("2027-01-04")).toEqual({ state: "old", on: "2026-12-20" });
  });

  it("a figure from an ended cycle: the same still says so, a difference only when it was checked", () => {
    const k = (minor: number) => card({ bankBefore: { minor: minor * 100, at: "2026-12-19 10:00" } });
    expect(check([spend(500, "2026-12-29", "10:00")], k(150_000))).toEqual(same("2026-12-19"));
    expect(check([spend(500, "2026-12-29", "10:00")], k(140_000))).toEqual({
      state: "old",
      on: "2026-12-19",
    });
    expect(check([told(1000, 149_000, "2026-12-30 14:00")], k(1))).toEqual(same());
  });

  it("no limit set: offers what he owes and what is left come to, which then agrees", () => {
    const none = { limitMinor: null };
    const list = [told(1000, 149_000, "2026-12-30 14:00"), spend(700, "2026-12-30", "18:00")];
    const offer = check(list, card(none));
    expect(offer).toEqual({ state: "offer", on: "2026-12-30", limitMinor: 200_000_00 });
    expect(check(list, card({ limitMinor: 200_000_00 }))).toEqual(same());
    // Nothing to offer from an ended cycle or an old one.
    const before = card({ ...none, bankBefore: { minor: 1, at: "2026-12-19 10:00" } });
    expect(check([], before)).toMatchObject({ state: "old" });
  });

  it("what is fit to keep", () => {
    expect(isBankLeft(0, "2026-12-30")).toBe(true);
    expect(isBankLeft(100, "2026-12-30 23:59")).toBe(true);
    for (const [m, at] of [
      [-1, "2026-12-30"],
      [1.5, "2026-12-30"],
      [1, null],
      [1, "30/12/26"],
      [1, "2026-12-30 24:00"],
    ])
      expect(isBankLeft(m, at)).toBe(false);
  });
});
