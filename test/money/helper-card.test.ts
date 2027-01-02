import { describe, expect, it } from "vitest";
import {
  type CardNames,
  cardOfTold,
  changesOf,
  type HelperCard,
  toldOfCard,
} from "../../src/money/helper-card";

const names: CardNames = {
  pots: [{ id: "fuel", name: "Fuel", currency: "LKR" }],
  paybackOf: (p) => (p === "mina" ? "due" : null),
  personOfPayback: (c) => (c === "due" ? "mina" : null),
};
const card = (c: Partial<HelperCard> = {}): HelperCard => ({
  id: "a",
  otherId: "b",
  kind: "spend",
  amountMinor: 150_000,
  currency: "LKR",
  on: "2026-11-12",
  dueOn: null,
  note: null,
  potId: null,
  placeId: null,
  toPlaceId: null,
  cardId: null,
  personId: null,
  personName: null,
  spendId: null,
  way: null,
  gotMinor: null,
  noPlace: false,
  commitmentId: null,
  sameAs: null,
  unsure: [],
  ...c,
});

describe("a laptop card as an entry", () => {
  const ids = { id: "a", otherId: "b" };
  it.each<[string, Partial<HelperCard>]>([
    ["a spend", { potId: "fuel", placeId: "purse", note: "fuel" }],
    ["a spend with no amount yet", { amountMinor: null, unsure: ["amountMinor"] }],
    ["a bill", { kind: "payment", commitmentId: "rent" }],
    ["money paid back", { kind: "paidBack", commitmentId: "due", personId: "mina" }],
    ["a spend from no place", { noPlace: true }],
    ["money back into no place", { kind: "gotBack", personId: "felix", noPlace: true }],
    ["income", { kind: "income", note: "logo job" }],
    ["money lent", { kind: "lent", personName: "Felix", dueOn: "2026-11-20" }],
    ["money borrowed", { kind: "borrowed", personName: "Felix" }],
    ["money got back", { kind: "gotBack", personId: "felix" }],
    ["a move", { kind: "move", placeId: "bank", toPlaceId: "purse" }],
    ["more in a pot", { kind: "pot", potId: "fuel", way: "add" }],
    ["a new pot", { kind: "pot", note: "Gym", way: "set" }],
    ["savings", { kind: "savings", way: "takeOut" }],
    ["a new amount", { kind: "changeSpend", spendId: "lunch" }],
  ])("%s goes there and back", (_, c) => {
    const told = toldOfCard(card(c), names);
    expect(told).not.toBeNull();
    expect(cardOfTold(told!, ids, names)).toEqual(card(c));
  });

  it("dollars changed are never a move: Change money enters them (SAB-197)", () => {
    const change = card({ kind: "move", currency: "USD", amountMinor: 2_000, placeId: "bank" });
    expect(toldOfCard(change, names)?.kind).toBe("move");
    expect(toldOfCard({ ...change, gotMinor: 500_000 }, names)).toBeNull();
  });

  it("paid back finds the pay back planned for that person", () => {
    expect(toldOfCard(card({ kind: "paidBack", personId: "mina" }), names)).toMatchObject({
      kind: "payment",
      commitmentId: "due",
    });
  });

  it.each<[string, Partial<HelperCard>]>([
    ["paid back with nothing planned", { kind: "paidBack", personId: "felix" }],
    ["a bill not named", { kind: "payment" }],
    ["savings with no way said", { kind: "savings" }],
    ["a new amount with no amount", { kind: "changeSpend", spendId: "lunch", amountMinor: null }],
    ["a new pot with no name", { kind: "pot", way: "set" }],
    ["got back from nobody", { kind: "gotBack" }],
  ])("%s is no entry", (_, c) => expect(toldOfCard(card(c), names)).toBeNull());

  it("on a card, a spend comes out of no place", () => {
    expect(toldOfCard(card({ cardId: "visa", placeId: "purse" }), names)).toMatchObject({
      cardId: "visa",
      placeId: null,
    });
  });
});

describe("what a correction changed", () => {
  const fuel = card({ potId: "fuel", note: "fuel" });
  const food = card({ id: "c", amountMinor: 45_000, note: "food" });
  const tea = card({ id: "d", amountMinor: 20_000, note: "tea" });

  it("marks only the card with another amount, new ids or not", () => {
    const now = [
      { ...fuel, id: "x", amountMinor: 120_000 },
      { ...food, id: "y" },
      { ...tea, id: "z" },
    ];
    expect(changesOf(now, [fuel, food, tea])).toEqual([
      { state: "changed", was: fuel },
      { state: "same" },
      { state: "same" },
    ]);
  });

  it("finds them in another order, and says which card is new", () => {
    expect(changesOf([tea, food, fuel], [fuel, tea])).toEqual([
      { state: "same" },
      { state: "new" },
      { state: "same" },
    ]);
  });

  it("only one before, read as another kind: it changed", () => {
    const lent = card({ kind: "lent", personName: "Fuel" });
    expect(changesOf([lent], [fuel])).toEqual([{ state: "changed", was: fuel }]);
  });

  it("nothing before (it had asked a question): all new", () => {
    expect(changesOf([fuel], [])).toEqual([{ state: "new" }]);
  });
});

describe("no place on a laptop card (SAB-219)", () => {
  it("a card kept from before says nothing of it, so the usual place is used", () => {
    const { noPlace: _, ...old } = card();
    expect(toldOfCard(old as HelperCard, names)).not.toHaveProperty("noPlace");
    expect(changesOf([card()], [old as HelperCard])).toEqual([{ state: "same" }]);
  });

  it("is for a card without a place or a card that pays, and a correction to it is a change", () => {
    expect(toldOfCard(card({ noPlace: true }), names)).toMatchObject({ placeId: null, noPlace: true });
    expect(toldOfCard(card({ noPlace: true, cardId: "visa" }), names)).not.toHaveProperty("noPlace");
    expect(toldOfCard(card({ noPlace: true, placeId: "purse" }), names)).not.toHaveProperty("noPlace");
    const was = card();
    expect(changesOf([card({ noPlace: true })], [was])).toEqual([{ state: "changed", was }]);
  });
});
