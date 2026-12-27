import { describe, expect, it } from "vitest";
import { type InSpend, sameSpend, type Told } from "../../src/money";

// SAB-191: the entry that is in already and looks the same as a card, so it is said before Save. Made-up data.

const told = (t: Partial<Extract<Told, { kind: "spend" }>> = {}): Told => ({
  kind: "spend",
  amountMinor: 245_000,
  currency: "LKR",
  on: "2026-11-12",
  placeId: null,
  potId: null,
  cardId: "visa",
  note: "Corner Shop",
  oneOff: false,
  at: "13:10",
  unsure: [],
  ...t,
});
const saved = (s: Partial<InSpend> = {}): InSpend => ({
  id: "s1",
  spentOn: "2026-11-12",
  spentAt: "13:10",
  currency: "LKR",
  amountMinor: 245_000,
  note: "Groceries",
  cardId: "visa",
  placeId: null,
  ...s,
});
const id = (t: Told, ...s: InSpend[]) => sameSpend(t, s)?.id ?? null;

describe("sameSpend: a card that looks like a spend in already", () => {
  it.each<[string, Partial<Extract<Told, { kind: "spend" }>>, Partial<InSpend>]>([
    ["same card and time, another note", {}, {}],
    ["typed in a few minutes after paying", {}, { spentAt: "13:18" }],
    ["same time, the card not read", { cardId: null }, {}],
    ["same time, saved with no card or place", {}, { cardId: null }],
    ["same place and time", { cardId: null, placeId: "bank" }, { cardId: null, placeId: "bank" }],
    ["same note, no time said", { at: null, cardId: null, note: "groceries" }, {}],
    ["same note but for capitals, spaces and dots", { at: null, note: " GROCERIES. " }, {}],
    ["same note, another card", { note: "Groceries", cardId: "amex" }, {}],
  ])("%s", (_, t, s) => expect(id(told(t), saved(s))).toBe("s1"));

  it.each<[string, Partial<Extract<Told, { kind: "spend" }>>, Partial<InSpend>]>([
    ["another amount", {}, { amountMinor: 245_100 }],
    ["another currency", {}, { currency: "USD" }],
    ["another day", {}, { spentOn: "2026-11-11" }],
    ["another card at that time", { cardId: "amex" }, {}],
    ["paid from a place, not the card", {}, { cardId: null, placeId: "wallet" }],
    ["same card, hours apart", {}, { spentAt: "18:40" }],
    ["same card, no time on the saved one, another note", {}, { spentAt: null }],
    ["no time said, another note", { at: null }, {}],
    ["neither has a note, no time said", { at: null, note: null }, { note: null }],
    ["notes with no letters are no note", { at: null, note: "-" }, { note: "." }],
    ["no amount yet on either", { amountMinor: null, note: "Groceries" }, { amountMinor: 0 }],
  ])("a clear miss says nothing: %s", (_, t, s) => expect(id(told(t), saved(s))).toBeNull());

  it("reads notes in Sinhala", () => {
    expect(id(told({ at: null, note: "තේ" }), saved({ note: "තේ" }))).toBe("s1");
    expect(id(told({ at: null, note: "තේ" }), saved({ note: "පාන්" }))).toBeNull();
  });

  it("names the nearest one when several fit", () => {
    const list = [saved({ id: "a", spentAt: "13:02" }), saved({ id: "b", spentAt: "13:11" })];
    expect(id(told(), ...list)).toBe("b");
    // No time said: the one with the same note.
    expect(id(told({ at: null, note: "Bus" }), saved(), saved({ id: "bus", note: "bus" }))).toBe("bus");
  });

  it("is for spends only", () => {
    const income: Told = {
      kind: "income",
      amountMinor: 245_000,
      currency: "LKR",
      on: "2026-11-12",
      placeId: null,
      note: "Groceries",
      unsure: [],
    };
    expect(id(income, saved())).toBeNull();
  });
});
