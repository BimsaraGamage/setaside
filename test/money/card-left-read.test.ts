import { describe, expect, it } from "vitest";
import { type BankNames, readBankMessage } from "../../src/money";

// Made-up banks, shops, card numbers and amounts only: the repo is public.
const names: BankNames = {
  spendingCurrency: "LKR",
  places: [{ id: "pl-bank", name: "Lotus Bank", currency: "LKR" }],
  cards: [{ id: "visa", name: "Visa", currency: "LKR" }],
};
const today = "2027-01-01";
const read = (text: string, n = names, stamp?: string, from = "") => {
  const r = readBankMessage(text, from, n, { today, stamp });
  return r && [r.cardId, r.bankLeftMinor, r.bankLeftAt];
};
const buy = (o: { amount?: string; when?: string; card?: string; left?: string }) =>
  `Dear Cardholder, Purchase at TEA HUT COLOMBO LK for ${o.amount ?? "LKR 650.00"} ${o.when ?? "on 30/12/26 02:15 PM "}has been authorised on your ${o.card ?? "credit card #4321"} ${o.left ?? "Card AVL BAL 90,000.00"}`;

describe("what the bank says is left on the card (SAB-212)", () => {
  it.each([
    ["no currency: the purchase's own", {}, 9_000_000],
    ["named in rupees", { left: "Avl Bal Rs. 1,250.50" }, 125_050],
    ["a limit", { left: "Available limit: LKR 400" }, 40_000],
    ["nothing left", { left: "Card AVL BAL 0.00" }, 0],
  ])("%s", (_why, o, left) => {
    expect(read(buy(o))).toEqual(["visa", left, "2026-12-30 14:15"]);
  });

  it.each([
    ["the card is in another currency", { amount: "USD 12.00" }],
    ["the balance is in another currency", { left: "Avl Bal USD 90.00" }],
    ["only the whole limit or what is owed", { left: "Credit limit 200,000.00 Balance 9,000.00" }],
    ["below zero", { left: "Card AVL BAL -500.00" }],
    ["two figures", { left: "Avl Bal 900.00 Avl limit 800.00" }],
    ["a debit card", { card: "Visa debit card" }],
    ["an account", { card: "Visa A/C xx12" }],
    ["no day in it", { when: "" }],
    ["a day to come", { when: "on 02/01/27 02:15 PM " }],
  ])("keeps none: %s", (_why, o) => {
    expect(read(buy(o))?.slice(1)).toEqual([undefined, undefined]);
  });

  it("keeps none when two cards fit and the message names neither", () => {
    const two = { ...names, cards: [...names.cards, { id: "amex", name: "Amex", currency: "LKR" }] };
    expect(read(buy({}), two)).toEqual([null, undefined, undefined]);
    expect(read(buy({ card: "Amex credit card" }), two)?.[0]).toBe("amex");
  });

  it("an account's message from a sender named like the card is no card figure", () => {
    const text = "LKR 300.00 debited from A/C xx12 on 30/12/26. Avl Bal LKR 9,000.00";
    expect(read(text, names, undefined, "VISA")).toEqual(["visa", undefined, undefined]);
  });

  it("the moment: its own words first, then the forwarder's stamp", () => {
    const stamp = "2026-12-30 14:17";
    expect(read(buy({}), names, stamp)?.[2]).toBe("2026-12-30 14:15");
    expect(read(buy({ when: "on 30/12/26 " }))?.[2]).toBe("2026-12-30");
    expect(read(buy({ when: "on 30/12/26 " }), names, stamp)?.[2]).toBe(stamp);
    expect(read(buy({ when: "on 29/12/26 " }), names, stamp)?.[2]).toBe("2026-12-29");
    expect(read(buy({ when: "" }), names, stamp)?.[2]).toBe(stamp);
  });
});
