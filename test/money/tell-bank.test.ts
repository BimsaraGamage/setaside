import { describe, expect, it } from "vitest";
import { checkTold, readCashOut, readToldBank, type TellNames } from "../../src/money";

// Made-up banks, places, account numbers and amounts only: the repo is public.
const names: TellNames = {
  today: "2026-12-20",
  cycleStartedOn: "2026-11-23",
  spendingCurrency: "LKR",
  pots: [{ id: "pot-food", name: "Groceries", currency: "LKR" }],
  places: [
    { id: "pl-purse", name: "Purse", currency: "LKR" },
    { id: "pl-bank", name: "Lotus Bank", currency: "LKR" },
    { id: "pl-wise", name: "Wise", currency: "USD" },
  ],
  cards: [{ id: "card-visa", name: "Visa", currency: "LKR" }],
  people: [],
  bills: [],
};

const ATM =
  "Dear Sir/Madam, Your A/C 123-4567****01 has been debited by Rs. 17005.00 (ATM @12:54 20/12/2026 at Lake Road Offsite) from Lotus Bank account";

describe("readCashOut: an ATM withdrawal", () => {
  it("reads amount, the bank place, the day and the time", () => {
    expect(readCashOut(ATM, "", names)).toEqual({
      amountMinor: 1700500,
      currency: "LKR",
      fromPlaceId: "pl-bank",
      on: "2026-12-20",
      at: "12:54",
    });
  });

  it("reads 'cash withdrawal' wording and a balance after", () => {
    const r = readCashOut(
      "Cash withdrawal of LKR 5,000.00 from A/C ***01 on 19/12/2026. Avl Bal LKR 20,000.00",
      "LOTUSBANK",
      names,
    );
    expect(r?.amountMinor).toBe(500000);
    expect(r?.fromPlaceId).toBe("pl-bank");
    expect(r?.on).toBe("2026-12-19");
  });

  it("is not a withdrawal when it failed, was reversed, or is a card purchase", () => {
    expect(readCashOut("ATM withdrawal of Rs 5,000.00 declined", "", names)).toBeNull();
    expect(readCashOut("ATM withdrawal of Rs 5,000.00 reversed to your A/C", "", names)).toBeNull();
    expect(readCashOut("Purchase at GREEN LEAF for LKR 1,250.00 on card #4321", "", names)).toBeNull();
  });
});

describe("readToldBank: a bank message pasted into Tell it", () => {
  it("an ATM withdrawal is Move money into the cash place, the odd rupees a bank fee", () => {
    expect(readToldBank(ATM, names)).toEqual([
      {
        kind: "move",
        amountMinor: 1700000,
        currency: "LKR",
        on: "2026-12-20",
        placeId: "pl-bank",
        toPlaceId: "pl-purse",
        unsure: [],
      },
      {
        kind: "spend",
        amountMinor: 500,
        currency: "LKR",
        on: "2026-12-20",
        at: "12:54",
        placeId: "pl-bank",
        potId: null,
        cardId: null,
        note: "ATM fee",
        oneOff: true,
        unsure: ["amountMinor"],
      },
    ]);
  });

  it("a whole-hundred withdrawal is one move; no cash place leaves 'to' to pick", () => {
    const noCash = { ...names, places: names.places.filter((p) => p.id !== "pl-purse") };
    const r = readToldBank("ATM withdrawal Rs 3,000.00 from Lotus Bank A/C ***01", noCash);
    expect(r).toHaveLength(1);
    expect(r?.[0]).toMatchObject({
      kind: "move",
      amountMinor: 300000,
      toPlaceId: null,
      unsure: ["toPlaceId"],
    });
  });

  it("a card spend message is a spend with the shop as its note", () => {
    const r = readToldBank(
      "Your A/C ****9876 has been debited with Rs.560.00 at CORNER BAKERY on 20/12/2026. Balance Rs.10,000.00",
      names,
    );
    expect(r).toEqual([
      expect.objectContaining({ kind: "spend", amountMinor: 56000, note: "Corner Bakery", placeId: null }),
    ]);
  });

  it("plain words are left to the plain-words reader", () => {
    expect(readToldBank("lunch 900 from purse", names)).toBeNull();
    expect(readToldBank("felix paid me 2,000", names)).toBeNull();
  });

  it("a day outside this cycle falls back to today, marked unsure", () => {
    const r = readToldBank(ATM.replace("20/12/2026", "02/11/2026"), names);
    expect(r?.[0]).toMatchObject({ on: "2026-12-20", unsure: ["on"] });
  });
});

describe("checkTold: a move", () => {
  it("needs two different places of the user, in its currency", () => {
    const move = {
      kind: "move" as const,
      amountMinor: 100,
      currency: "LKR",
      on: "2026-12-20",
      placeId: "pl-bank",
      toPlaceId: "pl-purse",
      unsure: [],
    };
    expect(checkTold(move, names)).toEqual([]);
    expect(checkTold({ ...move, toPlaceId: "pl-wise" }, names)).toEqual(["toPlaceId"]);
    expect(checkTold({ ...move, toPlaceId: "pl-bank" }, names)).toEqual(["toPlaceId"]);
    expect(checkTold({ ...move, placeId: null }, names)).toEqual(["placeId"]);
  });
});

describe("a pasted card purchase (SAB-181)", () => {
  const msg = (card: string, when = "27/12/26 02:15 PM") =>
    `Purchase at GREEN LEAF BAKERS for LKR 820.00 on ${when} has been authorised on your ${card} ending #4321.`;
  const on27: TellNames = { ...names, today: "2026-12-27" };
  const two: TellNames = {
    ...on27,
    cards: [...names.cards, { id: "card-amex", name: "Amex", currency: "LKR" }],
  };

  it("a credit card not named is the user's one card, never cash from a place", () => {
    expect(readToldBank(msg("credit card"), on27)).toEqual([
      expect.objectContaining({
        kind: "spend",
        amountMinor: 82_000,
        on: "2026-12-27",
        note: "Green Leaf Bakers",
        cardId: "card-visa",
        placeId: null,
        unsure: [],
      }),
    ]);
    // The bank's name beside it is not the account the money left.
    expect(readToldBank(msg("Lotus Bank credit card"), on27)?.[0]).toMatchObject({
      cardId: "card-visa",
      placeId: null,
    });
  });

  it("several cards: the first, to check; the one named when there is one; none: the place is to check", () => {
    expect(readToldBank(msg("credit card"), two)?.[0]).toMatchObject({
      cardId: "card-visa",
      unsure: ["cardId"],
    });
    expect(readToldBank(msg("Amex credit card"), two)?.[0]).toMatchObject({
      cardId: "card-amex",
      unsure: [],
    });
    expect(readToldBank(msg("credit card"), { ...on27, cards: [] })?.[0]).toMatchObject({
      cardId: null,
      placeId: null,
      unsure: ["placeId"],
    });
  });

  it("the country at the end is not the shop's name; paying the card off is not a card spend", () => {
    const at = (shop: string) => msg("credit card").replace("GREEN LEAF BAKERS", shop);
    expect(readToldBank(at("GREEN LEAF COLOMBO LK"), on27)?.[0]).toMatchObject({
      note: "Green Leaf Colombo",
    });
    expect(
      readToldBank("Transaction: LKR 5,000.00 paid to your credit card from Lotus Bank A/C ***01", on27)?.[0],
    ).toMatchObject({ cardId: null, placeId: "pl-bank" });
  });

  it("a debit card stays money from the place", () => {
    expect(readToldBank(msg("Lotus Bank debit card"), on27)?.[0]).toMatchObject({
      cardId: null,
      placeId: "pl-bank",
    });
  });

  it.each([
    ["27/12/26 02:15 PM", "14:15"],
    ["27/12/26 12:05 am", "00:05"],
    ["27/12/26 12:05PM", "12:05"],
    ["27/12/2026 14:15:30", "14:15"],
  ])("the time in %s is %s", (when, at) => {
    expect(readToldBank(msg("credit card", when), on27)?.[0]).toMatchObject({ at });
  });
});
