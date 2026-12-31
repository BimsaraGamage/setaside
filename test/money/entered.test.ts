import { describe, expect, test } from "vitest";
import { type AllIn, enteredSince } from "../../src/money/entered";
import type { Told } from "../../src/money/plain-words";

// SAB-205: a card's form saves under ids of its own; what is in now and was not before says it was entered.
const place = (id: string, movedMinor: number, balanceMinor: number | null = 100_000) => ({
  id,
  movedMinor,
  balanceMinor,
});
const spend = (id: string, amountMinor: number) => ({ id, amountMinor, note: "Bun", spentOn: "2026-12-31" });
const data = (more: object = {}) =>
  ({
    spends: [spend("s1", 8_000), spend("s2", 5_000)],
    commitments: [
      { id: "rent", payments: [{ id: "pay1" }] },
      { id: "gym", payments: [] },
    ],
    incomes: [{ id: "i1" }],
    people: [{ id: "felix", gotBack: [{ id: "g1" }] }],
    pots: [{ id: "fuel", name: "Fuel", usualAmountMinor: 1_000, amountMinor: 1_000 }],
    conversions: [],
    savings: [{ id: "l1" }],
    places: [place("bank", 0), place("purse", 0), place("tin", 0, null)],
    ...more,
  }) as unknown as AllIn;
const card = (told: object) => ({ id: "card", told: told as Told });
const before = data();

const kinds: [name: string, told: object, saved: object, other: object][] = [
  [
    "a payment",
    { kind: "payment", commitmentId: "rent" },
    { commitments: [{ id: "rent", payments: [{ id: "pay1" }, { id: "pay2" }] }] },
    {
      commitments: [
        { id: "rent", payments: [{ id: "pay1" }] },
        { id: "gym", payments: [{ id: "pay2" }] },
      ],
    },
  ],
  ["extra income", { kind: "income" }, { incomes: [{ id: "i1" }, { id: "i2" }] }, { savings: [] }],
  [
    "money lent",
    { kind: "lent" },
    { people: [{ id: "felix", gotBack: [] }, { id: "sam" }] },
    { incomes: [{ id: "i2" }] },
  ],
  [
    "money borrowed",
    { kind: "borrowed" },
    { people: [{ id: "felix", gotBack: [] }, { id: "sam" }] },
    { incomes: [{ id: "i2" }] },
  ],
  [
    "money got back",
    { kind: "gotBack", personId: "felix" },
    { people: [{ id: "felix", gotBack: [{ id: "g1" }, { id: "g2" }] }] },
    { people: [{ id: "felix", gotBack: [{ id: "g1" }], settledOn: "2026-12-31" }] },
  ],
  ["savings", { kind: "savings" }, { savings: [{ id: "l1" }, { id: "l2" }] }, { incomes: [] }],
  [
    "a pot",
    { kind: "pot", potId: "fuel" },
    { pots: [{ id: "fuel", name: "Fuel", usualAmountMinor: 1_000, amountMinor: 9_000 }] },
    {
      pots: [
        { id: "fuel", name: "Fuel", usualAmountMinor: 1_000, amountMinor: 1_000 },
        { id: "food", name: "Food", usualAmountMinor: 1, amountMinor: 1 },
      ],
    },
  ],
  [
    "a new amount",
    { kind: "edit", spendId: "s1", more: 0 },
    { spends: [spend("s1", 9_500), spend("s2", 5_000)] },
    { spends: [spend("s1", 8_000), spend("s2", 7_000)] },
  ],
  [
    "a new amount, several fit",
    { kind: "edit", spendId: "s1", more: 1 },
    { spends: [spend("s1", 8_000), spend("s2", 7_000)] },
    { spends: [spend("s1", 8_000), spend("s2", 5_000), spend("s3", 100)] },
  ],
];

describe.each(kinds)("%s", (_, told, saved, other) => {
  test("entered on its form, until Undo", () => {
    const is = enteredSince(card(told), before, data(saved));
    expect(is).toBeTypeOf("function");
    if (typeof is !== "function") return;
    expect(is(data(saved))).toBe(true);
    expect(is(before)).toBe(false);
  });
  test("nothing entered, or something else", () => {
    expect(enteredSince(card(told), before, data())).toBe("no");
    expect(enteredSince(card(told), before, data(other))).toBe("no");
  });
});

test("a spend and dollars changed are known by the card's own id", () => {
  const told = card({ kind: "spend" });
  expect(enteredSince(told, before, data({ spends: [spend("another", 8_000)] }))).toBe("no");
  expect(enteredSince(told, before, data({ spends: [spend("card", 9_000)] }))).toBeTypeOf("function");
  // Split with others, from its form: his share is the split's own spend.
  const split = data({ spends: [{ ...spend("share", 3_000), splitId: "bill" }] });
  const is = enteredSince(told, before, split);
  expect(typeof is === "function" && is(split) && !is(before)).toBe(true);
  const dollars = { id: "card", told: null, card: { gotMinor: 500 } as never };
  expect(enteredSince(dollars, before, data())).toBe("no");
  expect(enteredSince(dollars, before, data({ conversions: [{ id: "card" }] }))).toBeTypeOf("function");
});

describe("a move", () => {
  const told = card({ kind: "move", placeId: "bank", toPlaceId: "purse" });
  const after = data({ places: [place("bank", -500), place("purse", 500), place("tin", 0, null)] });
  test("out of one place and into the other, whatever is spent after it", () => {
    const is = enteredSince(told, before, after);
    expect(is).toBeTypeOf("function");
    if (typeof is !== "function") return;
    expect(is(data({ places: [place("bank", -600), place("purse", 500)] }))).toBe(true);
    expect(is(before)).toBe(false);
  });
  test("nothing moved", () => expect(enteredSince(told, before, data())).toBe("no"));
  test("a balance typed anew is no move, and leaves it open to ask", () => {
    const typed = data({ places: [place("bank", -500), place("purse", 0)] });
    expect(enteredSince(told, data({ places: [place("bank", 0), place("purse", 0)] }), typed)).toBe("unsure");
  });
  test("a place with no balance can't say", () => {
    const toTin = card({ kind: "move", placeId: "bank", toPlaceId: "tin" });
    expect(enteredSince(toTin, before, data())).toBe("unsure");
  });
});

test("a laptop card with something missing can't be told", () => {
  expect(enteredSince({ id: "card", told: null }, before, data())).toBe("unsure");
});
