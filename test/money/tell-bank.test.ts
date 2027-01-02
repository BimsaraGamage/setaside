import { describe, expect, it } from "vitest";
import { checkTold, readCashOut, readTold, readToldBank, type TellNames } from "../../src/money";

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

  it("his own words beside it, no place from free money, are kept (SAB-219)", () => {
    const message =
      "Your A/C ****9876 has been debited with Rs.560.00 at CORNER BAKERY on 20/12/2026 from Lotus Bank";
    const spend = { kind: "spend", amountMinor: 56000, note: "Corner Bakery", potId: null };
    expect(readToldBank(message, names)).toMatchObject([{ ...spend, placeId: "pl-bank" }]);
    expect(readToldBank(message, names)?.[0]).not.toHaveProperty("noPlace");
    for (const text of [`${message}\nno place, from free money`, `no place: ${message}`])
      expect(readToldBank(text, names)).toMatchObject([{ ...spend, placeId: null, noPlace: true }]);
    // A card spend has no place anyway, and a withdrawal is a move between two.
    const byCard = readToldBank("Purchase at GREEN LEAF for LKR 1,250.00 on Visa card. no place", names);
    expect(byCard).toMatchObject([{ cardId: "card-visa" }]);
    expect(byCard?.[0]).not.toHaveProperty("noPlace");
    expect(readToldBank(`${ATM}\nno place`, names)).toEqual(readToldBank(ATM, names));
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

describe("several bank messages, or his own words beside one (SAB-196)", () => {
  const CREDIT = "Yr A/C **1234 Credited Rs. 5,000.00:[EZ/FT/100000000001/FROM SAM] on 05-12 10:15:00";
  const DOLLARS = "Yr A/C **5678 Debited USD20.00:[EZ/FT/100000000002/FROM SAM] on 05-12 10:15:00";
  const DEBIT =
    "Yr A/C **1234 Debited Rs. 3,000.00:[CEFTOUT/1234/100000000003/from Sam/CFT] on 05-12 10:20:00";
  const BUS = "LKR 300.00 debited from A/C xx12 for BUS PASS";
  const TEA = "LKR 450.00 debited from A/C xx12 at TEA HUT";
  const CARD = "Purchase at TEA HUT for LKR 450.00 on card ending #4321";
  const paste = [
    CREDIT,
    "As of available bal :Rs. 20,000.00 -0110000000",
    DOLLARS,
    "As of available bal :USD100.00 -0110000000",
    DEBIT,
    "As of available bal :Rs. 17,000.00 -0110000000",
    "nimal 3000 settled with this",
  ];

  it.each([
    ["the whole paste", paste],
    ["the paste without his line", paste.slice(0, -1)],
    ["two debits", [BUS, TEA]],
    ["two debits with a blank line", [BUS, "", TEA]],
    ["two equal debits", [TEA, TEA]],
    ["the same card purchase twice", [CARD, CARD]],
    ["the same card purchase twice, a blank line between", [CARD, "", CARD]],
    ["a debit, then its charge in a message of its own", [BUS, "A/C xx12 debited for charges LKR 30.00"]],
    ["a credit then a debit", ["Your A/C xx12 has been credited with LKR 9,000.00", BUS]],
    ["a debit then a credit", [BUS, "Your A/C xx12 has been credited with LKR 9,000.00"]],
    ["two withdrawals", [ATM, ATM]],
    ["a debit and his line", [DEBIT, "nimal 3000 settled with this"]],
    ["a debit, its balance and his line", [BUS, "Avl Bal LKR 9,000.00", "nimal 300 settled with this"]],
    ["his line first", ["lunch with nimal", TEA]],
    ["his line with no amount", [CARD, "this was for nimal"]],
    ["his line under a wrapped message", ["Your A/C xx12 has been", "debited with Rs.560.00", "tea 200"]],
    ["his line about a balance", [BUS, "nimal balance 2000 later"]],
  ])("%s: nothing is read", (_why, lines) => {
    const text = lines.join("\n");
    expect(readToldBank(text, names)).toBeNull();
    expect(readTold(text, names)).toMatchObject({ unread: true });
  });

  it("one message that says debited and credited is not read, not even as plain words", () => {
    const both = "LKR 2,000.00 debited from A/C xx12 and credited to A/C xx99";
    expect(readToldBank(both, names)).toBeNull();
    expect(readTold(both, names)).toEqual({ unread: true, amount: null });
  });

  it("two messages run together in one line are not read either", () => {
    expect(readToldBank(`${BUS}. ${TEA}`, names)).toBeNull();
    expect(readTold(`${BUS}. ${TEA}`, names)).toMatchObject({ unread: true });
  });

  it.each([
    [
      "a card purchase, wrapped, with its balance",
      "Purchase at Green Leaf\nfor LKR 820.00 on 20/12/26 10:15\napproved on card ending #4321.\nAvl Bal LKR 9,000.00",
      82_000,
    ],
    [
      "an account debit, wrapped at a linking word",
      "Dear Customer,\nYour A/C xx12 has been debited with Rs.560.00 at\nCorner Bakery on 20/12/2026.\nAvailable balance after this is Rs.10,000.00\nThank you for banking with us\n- Lotus Bank",
      56_000,
    ],
    [
      "a debit with the bank's balance line",
      `${BUS}\nAs of available bal :Rs. 20,000.00 -0110000000`,
      30_000,
    ],
    ["the amount right before a colon", `${DEBIT}\nAs of available bal :Rs. 17,000.00 -0110000000`, 300_000],
    ["a line about who to call", `${TEA}\nIf this was not you call 0110000000`, 45_000],
    ["a line for questions", `${TEA}\nFor any queries call 0110000000`, 45_000],
    ["details on lines of their own", `${BUS}\nDate: 20/12/2026 10:15\nRef: 100000000001`, 30_000],
  ])("one message over several lines still reads: %s", (_why, text, amountMinor) => {
    expect(readToldBank(text, names)).toEqual([expect.objectContaining({ kind: "spend", amountMinor })]);
  });

  it("one withdrawal over several lines still reads, also with its fee said apart", () => {
    const lines = ATM.replace(" (ATM", "\n(ATM").replace(" from Lotus", "\nfrom Lotus");
    expect(readToldBank(`${lines}\nAvl Bal Rs. 20,000.00`, names)).toEqual(readToldBank(ATM, names));
    expect(
      readToldBank("Cash withdrawal of LKR 5,000.00 from Lotus Bank A/C ***01.\nFee LKR 30.00", names),
    ).toEqual([expect.objectContaining({ kind: "move", amountMinor: 500_000 })]);
  });

  it("his own lines, one of them by card, are still plain words", () => {
    expect(readTold("lunch 900 by card\ntea 200", names)).toHaveProperty("entries.length", 2);
  });
});

describe("a pasted phone reload (SAB-201)", () => {
  const reload = (when = "19-12 10:20:00") =>
    `Yr A/C **1234 Debited  Rs. 1,250.00:[EZ/MOBITEL RELOAD-0110000000] on ${when}\nAs of available bal :Rs. 20,000.00 -0110000000`;

  it("keeps what it was for, its day and its time", () => {
    expect(readToldBank(reload(), names)).toEqual([
      {
        kind: "spend",
        amountMinor: 125_000,
        currency: "LKR",
        on: "2026-12-19",
        at: "10:20",
        placeId: null,
        potId: null,
        cardId: null,
        note: "Mobitel Reload",
        oneOff: false,
        unsure: [],
      },
    ]);
  });

  const january: TellNames = { ...names, today: "2027-01-05", cycleStartedOn: "2026-12-23" };
  it.each([
    ["today itself", "20-12 10:20:00", names, "2026-12-20", "10:20", []],
    ["last December, in January", "30-12 10:20:00", january, "2026-12-30", "10:20", []],
    ["before this cycle", "02-11 10:20:00", names, "2026-12-20", null, ["on"]],
    ["after today, so last year's", "21-12 10:20:00", names, "2026-12-20", null, ["on"]],
    ["an impossible day", "31-02 10:20:00", names, "2026-12-20", null, []],
    ["an impossible month", "12-19 10:20:00", names, "2026-12-20", null, []],
    ["no time after it", "19-12", names, "2026-12-20", null, []],
    ["a leap day of an earlier year", "29-02 10:20:00", names, "2026-12-20", null, ["on"]],
  ])("%s", (_why, when, who, on, at, unsure) => {
    expect(readToldBank(reload(when), who)?.[0]).toMatchObject({ on, at, unsure });
  });

  it("an amount before a time is not a day", () => {
    const text = "A/C xx12 debited Rs 19.12 10:20:00 for BUS PASS";
    expect(readToldBank(text, names)?.[0]).toMatchObject({ amountMinor: 1912, on: "2026-12-20", at: null });
  });

  it("a withdrawal's day with no year is read the same way", () => {
    const r = readCashOut(
      "ATM withdrawal Rs 3,000.00 from Lotus Bank A/C ***01 on 19-12 10:20:00",
      "",
      names,
    );
    expect(r).toMatchObject({ on: "2026-12-19", at: "10:20" });
  });

  it("the same reload twice, or his own line beside one, are left unread", () => {
    expect(readToldBank(`${reload()}\n${reload()}`, names)).toBeNull();
    expect(readToldBank(`${reload()}\nthis was for nimal`, names)).toBeNull();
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

  it("the card network's town and country letters are not the shop's name (SAB-200)", () => {
    const text =
      "Dear Cardholder, Purchase at TEA HUT COLOMBO COLOMBO 05 COLK for LKR 820.00 on 27/12/26 02:15 PM has been authorised on your credit card #4321 Card AVL BAL 90,000.00";
    expect(readToldBank(text, on27)).toEqual([
      {
        kind: "spend",
        amountMinor: 82_000,
        currency: "LKR",
        on: "2026-12-27",
        at: "14:15",
        placeId: null,
        potId: null,
        cardId: "card-visa",
        note: "Tea Hut Colombo",
        oneOff: false,
        unsure: [],
        bankLeftMinor: 9_000_000,
        bankLeftAt: "2026-12-27 14:15",
      },
    ]);
    expect(readToldBank(text, two)?.[0]).toMatchObject({
      note: "Tea Hut Colombo",
      cardId: "card-visa",
      unsure: ["cardId"],
    });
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

describe("several bank messages that each read alone (SAB-213)", () => {
  const on1: TellNames = { ...names, today: "2027-01-01", cycleStartedOn: "2026-12-23" };
  const buy = (shop: string, amount: string, time: string, card = "credit card #4321") =>
    `Dear Cardholder, Purchase at ${shop} COLOMBO LK for LKR ${amount} on 01/01/27 ${time} has been authorised on your ${card} Card AVL BAL 90,000.00`;
  const FUEL = buy("GREEN FUEL", "1,000.00", "02:10 PM");
  const LEAF = buy("LEAF MARKET", "2,000.00", "03:20 PM");
  const fuel = {
    kind: "spend",
    amountMinor: 100_000,
    currency: "LKR",
    on: "2027-01-01",
    at: "14:10",
    placeId: null,
    potId: null,
    cardId: "card-visa",
    note: "Green Fuel Colombo",
    oneOff: false,
    unsure: [],
    bankLeftMinor: 9_000_000,
    bankLeftAt: "2027-01-01 14:10",
  };
  const leaf = {
    ...fuel,
    amountMinor: 200_000,
    at: "15:20",
    note: "Leaf Market Colombo",
    bankLeftAt: "2027-01-01 15:20",
  };
  const RELOAD =
    "Yr A/C **1234 Debited  Rs. 1,250.00:[EZ/MOBITEL RELOAD-0110000000] on 31-12 10:20:00\nAs of available bal :Rs. 20,000.00 -0110000000";
  const CASH = "ATM withdrawal Rs 3,000.00 from Lotus Bank A/C ***01 on 31/12/2026 09:05";

  it.each([
    ["a blank line between", `${FUEL}\n\n${LEAF}`],
    ["a blank line with spaces, as some phones copy it", `\n${FUEL}\r\n \r\n${LEAF}\n`],
    ["one after the other", `${FUEL}\n${LEAF}`],
    ["the greeting on its own line", `${FUEL}\n${LEAF}`.replaceAll("Cardholder, ", "Cardholder,\n")],
    ["wrapped", `${FUEL}\n\n${LEAF}`.replaceAll(" has been", "\nhas been")],
  ])("%s: one card each, with its own amount, shop, day, time and card", (_why, text) => {
    expect(readToldBank(text, on1)).toEqual([fuel, leaf]);
  });

  it("each card is its own: two named cards, and two buys of one price at one shop", () => {
    const two = { ...on1, cards: [...names.cards, { id: "card-amex", name: "Amex", currency: "LKR" }] };
    const text = `${buy("GREEN FUEL", "1,000.00", "02:10 PM", "Visa credit card")}\n\n${buy("LEAF MARKET", "2,000.00", "03:20 PM", "Amex credit card")}`;
    expect(readToldBank(text, two)).toEqual([fuel, { ...leaf, cardId: "card-amex" }]);
    const again = FUEL.replace("02:10", "02:40");
    expect(readToldBank(`${FUEL}\n\n${again}`, on1)).toEqual([
      fuel,
      { ...fuel, at: "14:40", bankLeftAt: "2027-01-01 14:40" },
    ]);
  });

  it("a purchase, a reload with its balance line and a withdrawal together, in their order", () => {
    for (const gap of ["\n", "\n\n"])
      expect(readToldBank([FUEL, RELOAD, CASH, LEAF].join(gap), on1)).toEqual([
        fuel,
        expect.objectContaining({
          amountMinor: 125_000,
          note: "Mobitel Reload",
          on: "2026-12-31",
          at: "10:20",
        }),
        expect.objectContaining({ kind: "move", amountMinor: 300_000, on: "2026-12-31" }),
        leaf,
      ]);
  });

  it.each([
    ["his own words after them", [FUEL, "", LEAF, "", "the fuel was for nimal"]],
    ["his own words between them", [FUEL, "nimal 500", LEAF]],
    ["his own spend beside them", [FUEL, "", LEAF, "", "tea 200"]],
    ["a payment that failed", [FUEL, "", LEAF.replace("authorised", "declined")]],
    [
      "a payment given back",
      [FUEL, "", "Purchase at GREEN FUEL for LKR 1,000.00 on your credit card #4321 reversed"],
    ],
    ["money in", [FUEL, "", "Your A/C xx12 has been credited with LKR 9,000.00"]],
    [
      "a transfer, which names no shop",
      [FUEL, "", "Yr A/C **5678 Debited Rs. 20.00:[EZ/FT/100000000002/FROM SAM]"],
    ],
    ["a currency he does not use", [FUEL, "", LEAF.replace("LKR", "EUR")]],
    ["a detail line that could be of either", [FUEL, "Date: 31/12/2026 10:15", LEAF]],
    ["two in one line", [`${FUEL} ${LEAF}`]],
    ["the same one twice among others", [FUEL, "", LEAF, "", FUEL]],
  ])("%s: the whole paste is left, no part is dropped", (_why, lines) => {
    const text = lines.join("\n");
    expect(readToldBank(text, on1)).toBeNull();
    expect(readTold(text, on1)).toMatchObject({ unread: true });
  });
});
