import { describe, expect, it } from "vitest";
import { type BankNames, plainMessage, readBankMessage } from "../../src/money";

// Made-up banks, shops, card numbers and amounts only: the repo is public.
const names: BankNames = {
  spendingCurrency: "LKR",
  places: [
    { id: "pl-wallet", name: "Wallet", currency: "LKR" },
    { id: "pl-bank", name: "Lotus Bank", currency: "LKR" },
    { id: "pl-wise", name: "Wise", currency: "USD" },
  ],
  cards: [
    { id: "card-visa", name: "Visa", currency: "LKR" },
    { id: "card-orchid", name: "Orchid card", currency: "LKR" },
  ],
};

const read = (text: string, from = "LOTUSBANK") => readBankMessage(text, from, names);

describe("readBankMessage: spends", () => {
  it("reads a card purchase: amount, currency and the shop", () => {
    const r = read(
      "Purchase at GREEN LEAF STORES for LKR 1,250.00 on 20/12/26 10:15 approved on card ending #4321. Avl Bal LKR 52,340.10",
    );
    expect(r).toEqual({
      amountMinor: 125000,
      currency: "LKR",
      shop: "Green Leaf Stores",
      title: "Green Leaf Stores",
      placeId: "pl-bank",
      cardId: null,
    });
  });

  it("reads a debit with the amount first and a balance after", () => {
    const r = read(
      "Your A/C ****9876 has been debited with Rs.560.00 at CORNER BAKERY. Balance Rs.10,000.00",
    );
    expect(r?.amountMinor).toBe(56000);
    expect(r?.shop).toBe("Corner Bakery");
  });

  it("reads the whole amount when a colon follows it (SAB-196)", () => {
    const r = read(
      "Yr A/C **1234 Debited Rs. 3,000.00:[CEFTOUT/1234/100000000003/from Sam/CFT] on 05-12 10:20:00",
    );
    expect(r?.amountMinor).toBe(300000);
  });

  it("skips a balance that comes before the amount", () => {
    const r = read("Avl Bal LKR 9,000.00. LKR 300.00 debited from A/C xx12 for BUS PASS");
    expect(r?.amountMinor).toBe(30000);
  });

  it("reads a payment to someone", () => {
    const r = read("LKR 2,000.00 paid to CITY WATER BOARD from A/C ****1111 on 20-12-2026");
    expect(r?.amountMinor).toBe(200000);
    expect(r?.shop).toBe("City Water Board");
  });

  it("gives a plain title with no digits when the shop is not said", () => {
    const r = read("Transaction of LKR 780.00 on your card ending 4321 was successful.");
    expect(r).toMatchObject({ amountMinor: 78000, shop: null, title: "Bank payment" });
  });

  it("never keeps digits or card numbers in the shop name", () => {
    const r = read("Purchase at SHOP 24 x4321 for LKR 100.00");
    expect(r?.shop).toBe("Shop");
    expect(r?.title).not.toMatch(/\d/);
  });

  it.each([
    ["TEA HUT COLOMBO COLOMBO 05 COLK", "Tea Hut Colombo"],
    ["TEA HUT COLOMBO COLOMBO LK", "Tea Hut Colombo"],
    ["TEA HUT KANDY KANLK", "Tea Hut Kandy"],
    ["GREEN LEAF COLOMBO LK", "Green Leaf Colombo"],
    // Real names stay whole, also when an earlier word starts the same.
    ["LOTUS SILK", "Lotus Silk"],
    ["SILVER SILK", "Silver Silk"],
    ["MINT MILK", "Mint Milk"],
    ["TEA TEA HUT", "Tea Tea Hut"],
    ["PIZZA PIZZA", "Pizza Pizza"],
    ["GREEN LEAF COLK", "Green Leaf Colk"],
  ])("tidies the shop %s to %s (SAB-200)", (said, shop) => {
    expect(read(`Purchase at ${said} for LKR 100.00`)?.shop).toBe(shop);
  });

  it.each([
    ["[EZ/MOBITEL RELOAD-0110000000]", "Mobitel Reload"],
    ["[EZ/MOBITEL RELOAD - 0110000000]", "Mobitel Reload"],
    ["[EZ/MOBITEL RELOAD]", "Mobitel Reload"],
    ["[EZ/MOBITEL RELOAD-0110000000] at TEA HUT", "Tea Hut"],
    // Transfers and bare numbers name no shop.
    ["[CEFTOUT/1234/100000000003/from Sam/CFT]", null],
    ["[EZ/FT/100000000001/FROM SAM]", null],
    ["[EZ/FT-100000000001]", null],
    ["[EZ/CEFTOUT-100000000001]", null],
    ["[EZ/CEFT TRANSFER-100000000001]", null],
    ["[EZ/TRANSFER-100000000001]", null],
    ["[EZ/FTTH INTERNET-0110000000]", "Ftth Internet"],
    ["[EZ/0110000000]", null],
  ])("the bank's brackets %s name %s (SAB-201)", (said, shop) => {
    const r = read(`Yr A/C **1234 Debited  Rs. 1,250.00:${said} on 19-12 10:20:00`);
    expect(r).toMatchObject({ amountMinor: 125_000, shop, title: shop ?? "Bank payment" });
  });

  it("reads a dollar purchase as dollars", () => {
    const r = read("Purchase at WEB HOSTING CO for USD 12.99 on card ending 4321 approved");
    expect(r).toMatchObject({ amountMinor: 1299, currency: "USD" });
  });

  it("picks a card named in the sender or the message over the place", () => {
    expect(read("Purchase at TEA HUT for LKR 450.00 on your Visa card ending 1234")).toMatchObject({
      cardId: "card-visa",
      placeId: null,
    });
    expect(read("Purchase at TEA HUT for LKR 450.00", "ORCHIDCARD")?.cardId).toBe("card-orchid");
  });

  it("matches a place by name in the sender, spaces and case ignored", () => {
    expect(read("LKR 300.00 debited for BUS PASS", "LotusBank")?.placeId).toBe("pl-bank");
    expect(read("LKR 300.00 debited for BUS PASS", "OTHERBANK")?.placeId).toBeNull();
  });

  it("names no place or card whose currency is not the message's", () => {
    // Wise is a dollar place; the message is in rupees.
    expect(read("LKR 300.00 debited for BUS PASS", "WISE")?.placeId).toBeNull();
  });
});

describe("readBankMessage: not a spend", () => {
  it.each([
    ["money in", "Your A/C ****9876 has been credited with LKR 150,000.00. Salary."],
    ["a refund", "Refund of LKR 1,250.00 from GREEN LEAF STORES credited to your card."],
    ["a code", "Your OTP for the purchase of LKR 1,250.00 at GREEN LEAF STORES is 482913."],
    ["a declined one", "Transaction of LKR 900.00 at TEA HUT was declined. Insufficient funds."],
    ["a statement", "Your card statement balance is LKR 45,000.00. Minimum due LKR 2,250.00 by 05/01/27."],
    ["a cash withdrawal", "Cash withdrawal of LKR 5,000.00 at ATM CITY BRANCH from A/C ****1111."],
    ["no money said", "Dear customer, our branches are closed on 25 December."],
    ["no currency said", "You spent 500 points at TEA HUT."],
  ])("%s", (_why, text) => {
    expect(read(text)).toBeNull();
  });
});

describe("plainMessage", () => {
  it("collapses spaces the way the laptop sender does (SAB-117), so one message is one event", () => {
    expect(plainMessage("  LKR 1.00\n debited \t at  X ")).toBe("LKR 1.00 debited at X");
  });
});
