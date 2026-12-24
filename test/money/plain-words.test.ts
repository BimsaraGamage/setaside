import { describe, expect, it } from "vitest";
import { checkTold, readAmounts, readTold, type TellNames, toldMinor } from "../../src/money";

// Made-up names and amounts only: the repo is public.
const names: TellNames = {
  today: "2026-12-16", // a Wednesday
  cycleStartedOn: "2026-11-25",
  spendingCurrency: "LKR",
  salaryCurrency: "USD",
  pots: [
    { id: "pot-groc", name: "Groceries", currency: "LKR" },
    { id: "pot-fuel", name: "Fuel", currency: "LKR" },
    { id: "pot-subs", name: "Subscriptions", currency: "USD" },
  ],
  places: [
    { id: "pl-wallet", name: "Wallet", currency: "LKR" },
    { id: "pl-bank", name: "Main bank", currency: "LKR" },
    { id: "pl-wise", name: "Wise", currency: "USD" },
  ],
  cards: [
    { id: "card-visa", name: "Visa", currency: "LKR" },
    { id: "card-amex", name: "Amex", currency: "LKR" },
  ],
  people: [{ id: "pd-felix", name: "Felix", currency: "LKR" }],
  bills: [
    { id: "c-rent", name: "Rent", currency: "LKR", cardId: null },
    { id: "c-net", name: "Internet", currency: "LKR", cardId: null },
    { id: "c-visa", name: "Visa bill", currency: "LKR", cardId: "card-visa" },
  ],
};

const one = (text: string, n: TellNames = names) => {
  const r = readTold(text, n);
  if (!("entries" in r)) throw new Error(`not read: ${JSON.stringify(r)}`);
  expect(r.entries).toHaveLength(1);
  return r.entries[0]!;
};

describe("amount reader (shared with the bank message parser)", () => {
  it.each([
    ["1,250", "1250", 0],
    ["1250.50", "1250.50", 0],
    ["1.2k", "1.2", 3],
    ["2k", "2", 3],
    ["1.5 lakh", "1.5", 5],
    ["Rs. 900", "900", 0],
    ["LKR 4,500.00", "4500.00", 0],
    ["$20", "20", 0],
    ["20 dollars", "20", 0],
  ])("reads %s", (text, digits, power) => {
    const [a] = readAmounts(text);
    expect(a?.digits).toBe(digits);
    expect(a?.power).toBe(power);
  });

  it("names the currency it says", () => {
    expect(readAmounts("Rs. 900")[0]?.said).toBe("rupee");
    expect(readAmounts("LKR 900")[0]?.said).toBe("LKR");
    expect(readAmounts("$20")[0]?.said).toBe("dollar");
    expect(readAmounts("20 usd")[0]?.said).toBe("USD");
    expect(readAmounts("900")[0]?.said).toBeNull();
  });

  it("skips times, ordinals and days of the month", () => {
    expect(readAmounts("at 14:05 on the 3rd")).toEqual([]);
  });

  it("turns into minor units without floats", () => {
    const [k] = readAmounts("1.25k");
    expect(toldMinor(k!, "LKR")).toBe(125_000);
    expect(toldMinor(k!, "JPY")).toBe(1_250);
    expect(toldMinor(readAmounts("0.105")[0]!, "LKR")).toBeNull();
    expect(toldMinor(readAmounts("0")[0]!, "LKR")).toBeNull();
  });
});

describe("plain words → entries", () => {
  it("a spend from a pot by card", () => {
    expect(one("paid 1,250 for groceries by card")).toEqual({
      kind: "spend",
      amountMinor: 125_000,
      currency: "LKR",
      on: "2026-12-16",
      potId: "pot-groc",
      cardId: "card-visa",
      placeId: null,
      note: null,
      oneOff: false,
      unsure: ["cardId"],
    });
  });

  it("a named card and a place", () => {
    const e = one("spent 900 on lunch with amex");
    expect(e).toMatchObject({ kind: "spend", cardId: "card-amex", note: "Lunch", unsure: [] });
    expect(one("lunch 900 from wallet")).toMatchObject({ placeId: "pl-wallet", cardId: null, note: "Lunch" });
  });

  it("day words", () => {
    expect(one("fuel 3000 yesterday")).toMatchObject({ on: "2026-12-15", potId: "pot-fuel" });
    expect(one("bought shoes 8,500 on monday")).toMatchObject({ on: "2026-12-14", note: "Shoes" });
    expect(one("taxi 600 3 days ago")).toMatchObject({ on: "2026-12-13" });
    // Before the cycle started: today, marked unsure.
    expect(one("taxi 600 40 days ago")).toMatchObject({ on: "2026-12-16", unsure: ["on"] });
  });

  it("a pot in the salary currency", () => {
    expect(one("$12.99 subscriptions")).toMatchObject({
      kind: "spend",
      amountMinor: 1_299,
      currency: "USD",
      potId: "pot-subs",
    });
  });

  it("one-off", () => {
    expect(one("one-off gift 5000")).toMatchObject({ oneOff: true, note: "Gift" });
  });

  it("no amount: a spend to finish", () => {
    expect(one("groceries at the market")).toMatchObject({
      kind: "spend",
      amountMinor: null,
      potId: "pot-groc",
    });
  });

  it("a bill payment", () => {
    expect(one("paid rent 45,000")).toEqual({
      kind: "payment",
      commitmentId: "c-rent",
      amountMinor: 4_500_000,
      currency: "LKR",
      on: "2026-12-16",
      placeId: null,
      unsure: [],
    });
    expect(one("paid the visa 20k from main bank")).toMatchObject({
      kind: "payment",
      commitmentId: "c-visa",
      placeId: "pl-bank",
    });
    expect(one("internet bill paid")).toMatchObject({
      kind: "payment",
      commitmentId: "c-net",
      amountMinor: null,
    });
  });

  it("extra income", () => {
    expect(one("got 15,000 for the logo job into main bank")).toEqual({
      kind: "income",
      amountMinor: 1_500_000,
      currency: "LKR",
      on: "2026-12-16",
      placeId: "pl-bank",
      note: "Logo job",
      unsure: [],
    });
    expect(one("received $200 freelance in wise")).toMatchObject({
      kind: "income",
      currency: "USD",
      placeId: "pl-wise",
    });
  });

  it("lent and borrowed", () => {
    expect(one("lent 2000 to Nimal")).toEqual({
      kind: "lent",
      personName: "Nimal",
      amountMinor: 200_000,
      currency: "LKR",
      on: "2026-12-16",
      placeId: null,
      unsure: [],
    });
    expect(one("gave felix 1500 from wallet")).toMatchObject({
      kind: "lent",
      personName: "Felix",
      placeId: "pl-wallet",
    });
    expect(one("borrowed 10k from Saman Perera")).toMatchObject({
      kind: "borrowed",
      personName: "Saman Perera",
      amountMinor: 1_000_000,
    });
  });

  it("got back", () => {
    expect(one("felix paid me 1000")).toEqual({
      kind: "gotBack",
      personId: "pd-felix",
      amountMinor: 100_000,
      currency: "LKR",
      on: "2026-12-16",
      placeId: null,
      unsure: [],
    });
    expect(one("got 500 back from Felix")).toMatchObject({ kind: "gotBack", personId: "pd-felix" });
  });

  it("several lines, each read", () => {
    const r = readTold("lunch 900\nfelix paid me 2000", names);
    expect("entries" in r && r.entries.map((e) => e.kind)).toEqual(["spend", "gotBack"]);
  });

  it("leaves to the fallback what it can't read", () => {
    // Two amounts in one line.
    expect(readTold("lunch 900 cash, Felix paid me 2,000", names)).toEqual({ unread: true, amount: "900" });
    // Got back from someone with nothing lent.
    expect(readTold("Saman paid me back 500", names)).toEqual({ unread: true, amount: "500" });
    // Lent with no one named.
    expect(readTold("lent 500", names)).toEqual({ unread: true, amount: "500" });
    expect(readTold("   ", names)).toEqual({ unread: true, amount: null });
  });

  it("says what it can't do from a sentence", () => {
    expect(readTold("salary 250,000 came in", names)).toEqual({ cant: "salary" });
    expect(readTold("changed $100 to rupees", names)).toEqual({ cant: "dollars" });
    expect(readTold("delete yesterday's lunch", names)).toEqual({ cant: "edit" });
  });
});

describe("pots, moves and savings in plain words (SAB-127)", () => {
  it.each([
    ["there should be 8000 setaside to this month fuel"],
    ["set aside 8000 for fuel"],
    ["fuel 8000 this month"],
    ["fuel pot 8000"],
    ["keep 8k for fuel this cycle"],
    ["change fuel pot to 8000"],
  ])("%s sets the Fuel pot this cycle", (text) => {
    expect(one(text)).toMatchObject({
      kind: "pot",
      potId: "pot-fuel",
      mode: "set",
      amountMinor: 800000,
      currency: "LKR",
    });
  });

  it.each([["add 2000 to fuel"], ["top up fuel pot by 2000"], ["2000 more for groceries"]])(
    "%s adds to a pot",
    (text) => {
      expect(one(text)).toMatchObject({ kind: "pot", mode: "add", amountMinor: 200000 });
    },
  );

  it("a pot not made yet is a new pot", () => {
    expect(one("set aside 5000 for gym")).toMatchObject({
      kind: "pot",
      potId: null,
      potName: "Gym",
      mode: "set",
      amountMinor: 500000,
    });
    expect(one("new pot gifts 3000")).toMatchObject({ kind: "pot", potId: null, potName: "Gifts" });
    expect(one("set aside 4,000 for gym this month")).toMatchObject({ potName: "Gym" });
    expect(one("budget 6000 for kids school this cycle")).toMatchObject({ potName: "Kids school" });
    expect("unread" in readTold("set aside 5000 for this month", names)).toBe(true);
  });

  it("a dollar pot keeps its currency; another currency said is not read", () => {
    expect(one("set aside $15 for subscriptions")).toMatchObject({ potId: "pot-subs", currency: "USD" });
    expect("unread" in readTold("set aside Rs 900 for subscriptions", names)).toBe(true);
  });

  it("spends from a pot stay spends", () => {
    expect(one("spent 3000 on fuel")).toMatchObject({ kind: "spend", potId: "pot-fuel" });
    expect(one("fuel 3000")).toMatchObject({ kind: "spend", potId: "pot-fuel" });
    expect(one("fuel 3000 yesterday")).toMatchObject({ kind: "spend" });
  });

  it("moves between two places", () => {
    expect(one("moved 5000 from main bank to wallet")).toMatchObject({
      kind: "move",
      placeId: "pl-bank",
      toPlaceId: "pl-wallet",
      amountMinor: 500000,
    });
    expect(one("transferred 2k to wallet from main bank")).toMatchObject({
      placeId: "pl-bank",
      toPlaceId: "pl-wallet",
    });
  });

  it("puts in and takes out of savings", () => {
    expect(one("put 5000 in savings")).toMatchObject({
      kind: "savings",
      direction: "put_in",
      amountMinor: 500000,
    });
    expect(one("took 3000 out of savings")).toMatchObject({ kind: "savings", direction: "take_out" });
    expect(one("saved 1000 into savings from main bank")).toMatchObject({
      direction: "put_in",
      placeId: "pl-bank",
    });
  });

  it("checkTold takes pots, moves and savings with the user's own ids only", () => {
    const pot = one("set aside 8000 for fuel");
    expect(checkTold(pot, names)).toEqual([]);
    expect(checkTold({ ...pot, potId: "pot-other" } as typeof pot, names)).toContain("potId");
    expect(checkTold({ ...pot, potId: null, potName: " " } as typeof pot, names)).toContain("potName");
    expect(checkTold(one("put 5000 in savings"), names)).toEqual([]);
  });
});

describe("checkTold: an entry only with this user's own ids", () => {
  const read = one("paid 1,250 for groceries by card");
  if (read.kind !== "spend") throw new Error("not a spend");
  const spend = read;

  it("keeps a good entry", () => {
    expect(checkTold(spend, names)).toEqual([]);
  });

  it("refuses ids that are not theirs, a bad amount or day", () => {
    expect(checkTold({ ...spend, potId: "someone-else" }, names)).toEqual(["potId"]);
    expect(checkTold({ ...spend, cardId: "x" }, names)).toEqual(["cardId"]);
    expect(checkTold({ ...spend, amountMinor: -5 }, names)).toEqual(["amountMinor"]);
    expect(checkTold({ ...spend, on: "2026-11-01" }, names)).toEqual(["on"]);
    expect(checkTold({ ...spend, currency: "EUR" }, names)).toEqual(["currency"]);
    expect(
      checkTold(
        {
          kind: "gotBack",
          personId: "pd-x",
          amountMinor: 1,
          currency: "LKR",
          on: names.today,
          placeId: null,
          unsure: [],
        },
        names,
      ),
    ).toEqual(["personId"]);
    expect(
      checkTold(
        {
          kind: "payment",
          commitmentId: "c-x",
          amountMinor: 1,
          currency: "LKR",
          on: names.today,
          placeId: null,
          unsure: [],
        },
        names,
      ),
    ).toEqual(["commitmentId"]);
    expect(
      checkTold(
        {
          kind: "lent",
          personName: " ",
          amountMinor: 1,
          currency: "LKR",
          on: names.today,
          placeId: null,
          unsure: [],
        },
        names,
      ),
    ).toEqual(["personName"]);
  });
});
