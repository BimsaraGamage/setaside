import { describe, expect, it } from "vitest";
import { type InNow, sameMoney, type Told } from "../../src/money";

// SAB-194: a loan, money that came in, a payment or a savings move that is in already is said before Save.
// Made-up data.

const TODAY = "2026-11-12";
const YESTERDAY = "2026-11-11";
const money = { amountMinor: 500_000, currency: "LKR" };
const base = { ...money, on: TODAY, placeId: null, unsure: [] };
const now = (x: Partial<InNow> = {}): InNow => ({
  spends: [],
  commitments: [],
  incomes: [],
  people: [],
  savings: [],
  ...x,
});
const person = (x: Partial<InNow["people"][number]> = {}) => ({
  id: "p1",
  direction: "borrowed" as const,
  personName: "Felix",
  ...money,
  madeOn: TODAY,
  ...x,
});
const income = (x: Partial<InNow["incomes"][number]> = {}) => ({
  id: "i1",
  kind: "extra" as const,
  ...money,
  receivedOn: TODAY,
  note: null,
  personDebtId: null,
  ...x,
});
const bill = (x: object = {}, name = "House rent") => ({
  id: "c1",
  name,
  payments: [{ id: "pay1", ...money, paidOn: TODAY, ...x }],
});
const loan = (x: object = {}): Told => ({ kind: "borrowed", personName: "Felix", ...base, ...x }) as Told;
const lent = (x: object = {}): Told => ({ kind: "lent", personName: "Felix", ...base, ...x }) as Told;
const extra = (note: string | null, x: object = {}): Told =>
  ({ kind: "income", note, ...base, ...x }) as Told;
const back = (x: object = {}): Told => ({ kind: "gotBack", personId: "p1", ...base, ...x }) as Told;
const pay = (x: object = {}): Told => ({ kind: "payment", commitmentId: "c1", ...base, ...x }) as Told;
const save = (x: object = {}): Told => ({ kind: "savings", direction: "put_in", ...base, ...x }) as Told;
const spend = (note: string | null): Told => ({
  kind: "spend",
  ...base,
  potId: null,
  cardId: null,
  note,
  oneOff: false,
});
const lentTo = person({ direction: "lent" });
const move = (x: object = {}): Told =>
  ({ kind: "move", ...base, placeId: "bank", toPlaceId: "wallet", ...x }) as Told;
const moved = (x: object = {}) => ({
  moves: [{ id: "m1", ...money, placeId: "bank", toPlaceId: "wallet", on: TODAY, ...x }],
});
const line = (kind: string, amountMinor: number, on = TODAY) => ({
  id: "l1",
  kind,
  currency: "LKR",
  amountMinor,
  on,
});

describe("sameMoney: a card that looks like an entry in already", () => {
  it.each<[string, Told, Partial<InNow>, string]>([
    ["a loan said twice", loan(), { people: [person()] }, "p1"],
    ["the name in other capitals", loan({ personName: "felix " }), { people: [person()] }, "p1"],
    ["a loan of yesterday, entered today", loan({ on: YESTERDAY }), { people: [person()] }, "p1"],
    [
      "a loan entered yesterday, said of yesterday",
      loan({ on: YESTERDAY }),
      { people: [person({ madeOn: YESTERDAY })] },
      "p1",
    ],
    ["a loan in as extra income", loan(), { incomes: [income({ note: "from Felix" })] }, "i1"],
    ["a loan in as income with no note", loan(), { incomes: [income()] }, "i1"],
    ["money lent said twice", lent(), { people: [lentTo] }, "p1"],
    [
      "income, the same note",
      extra("Old phone sold"),
      { incomes: [income({ note: "old phone sold." })] },
      "i1",
    ],
    ["income, no note on the card", extra(null), { incomes: [income({ note: "Gift" })] }, "i1"],
    ["income, no note on the saved one", extra("Gift"), { incomes: [income()] }, "i1"],
    [
      "income that is in as a loan",
      extra("Felix"),
      { incomes: [income({ kind: "borrowed", personDebtId: "p1" })], people: [person()] },
      "i1",
    ],
    ["income that is the salary", extra(null), { incomes: [income({ kind: "salary" })] }, "i1"],
    [
      "money got back said twice",
      back(),
      { incomes: [income({ kind: "paid_back", personDebtId: "p1" })], people: [lentTo] },
      "i1",
    ],
    [
      "got back on another loan of the same person",
      back({ personId: "p2" }),
      {
        incomes: [income({ kind: "paid_back", personDebtId: "p1" })],
        people: [lentTo, person({ id: "p2", direction: "lent" })],
      },
      "i1",
    ],
    ["a part payment said twice", pay(), { commitments: [bill()] }, "pay1"],
    ["a paid bill said again reads as a spend", spend("rent"), { commitments: [bill()] }, "pay1"],
    ["put in savings twice", save(), { savings: [line("put_in", 500_000)] }, "l1"],
    ["taken out twice", save({ direction: "take_out" }), { savings: [line("take_out", -500_000)] }, "l1"],
  ])("%s", (_, e, x, id) => expect(sameMoney(e, now(x), TODAY)).toBe(id));

  it.each<[string, Told, Partial<InNow>]>([
    ["another amount", loan({ amountMinor: 400_000 }), { people: [person()] }],
    ["another currency", loan({ currency: "USD" }), { people: [person()] }],
    ["another person", loan({ personName: "Anna" }), { people: [person()] }],
    ["a loan of an earlier day", loan(), { people: [person({ madeOn: YESTERDAY })] }],
    ["lent, not borrowed", loan(), { people: [lentTo] }],
    ["borrowed, not lent", lent(), { people: [person()] }],
    ["money lent is not money that came in", lent(), { incomes: [income()] }],
    ["income with another note", extra("Gift"), { incomes: [income({ note: "Old phone sold" })] }],
    ["part of a word is no name", extra("Ann"), { incomes: [income({ note: "Annual refund" })] }],
    ["income of another day", extra("Gift", { on: YESTERDAY }), { incomes: [income({ note: "Gift" })] }],
    ["money counted as not entered", extra("Gift"), { incomes: [income({ note: "Money not entered" })] }],
    ["money brought over from last cycle", extra(null), { incomes: [income({ kind: "leftover" })] }],
    [
      "an equal share from another friend",
      back({ personId: "p2" }),
      {
        incomes: [income({ kind: "paid_back", personDebtId: "p1" })],
        people: [lentTo, person({ id: "p2", direction: "lent", personName: "Anna" })],
      },
    ],
    ["another bill", pay({ commitmentId: "c2" }), { commitments: [bill()] }],
    ["a payment of another day", pay(), { commitments: [bill({ paidOn: YESTERDAY })] }],
    ["a spend with another name than the bill", spend("Lunch"), { commitments: [bill()] }],
    ["a spend with no note", spend(null), { commitments: [bill()] }],
    ["the other way with savings", save(), { savings: [line("take_out", -500_000)] }],
    ["a goal's set-aside", save(), { savings: [line("set_aside", 500_000)] }],
    ["no amount read", pay({ amountMinor: null }), { commitments: [bill()] }],
  ])("a clear miss says nothing: %s", (_, e, x) => expect(sameMoney(e, now(x), TODAY)).toBeNull());

  it("cards of one reading are not each other's double, also by their second id", () => {
    const all = now({ people: [person()], incomes: [income({ kind: "borrowed", personDebtId: "p1" })] });
    expect(sameMoney(loan(), all, TODAY, new Set(["p1", "i1"]))).toBeNull();
    expect(sameMoney(extra("Felix"), all, TODAY, new Set(["p1", "i1"]))).toBeNull();
  });

  it("names the one with the same name before one with none", () => {
    const all = now({ incomes: [income({ id: "a" }), income({ id: "b", note: "Gift" })] });
    expect(sameMoney(extra("Gift"), all, TODAY)).toBe("b");
  });
});

// SAB-203: Move money. A move is dated by when it was entered.
describe("sameMoney: a move that is in already", () => {
  const TWO_DAYS_AGO = "2026-11-10";
  it.each<[string, Told, Partial<InNow>]>([
    ["said twice", move(), moved()],
    ["of yesterday, entered today", move({ on: YESTERDAY }), moved()],
    ["of yesterday, entered yesterday", move({ on: YESTERDAY }), moved({ on: YESTERDAY })],
    ["of two days ago, entered the day after", move({ on: TWO_DAYS_AGO }), moved({ on: YESTERDAY })],
  ])("%s", (_, said, all) => {
    expect(sameMoney(said, now(all), TODAY)).toBe("m1");
  });
  it.each<[string, Told, Partial<InNow>]>([
    ["another amount", move({ amountMinor: 400_000 }), moved()],
    ["another currency", move({ currency: "USD" }), moved()],
    ["out of another place", move({ placeId: "purse" }), moved()],
    ["into another place", move({ toPlaceId: "purse" }), moved()],
    ["the other way", move({ placeId: "wallet", toPlaceId: "bank" }), moved()],
    ["into no place yet", move({ toPlaceId: null }), moved()],
    ["entered before the day said", move(), moved({ on: YESTERDAY })],
    ["no list of moves here", move(), {}],
  ])("not %s", (_, said, all) => {
    expect(sameMoney(said, now(all), TODAY)).toBeNull();
  });
  it("not a card of the same reading", () => {
    expect(sameMoney(move(), now(moved()), TODAY, new Set(["m1"]))).toBeNull();
  });
});
