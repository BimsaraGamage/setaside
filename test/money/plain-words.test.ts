import { describe, expect, it } from "vitest";
import { checkTold, readAmounts, readTold, sameSpend, type TellNames, toldMinor } from "../../src/money";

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

  it("reads the whole amount right before a colon, never a part of it (SAB-196)", () => {
    expect(readAmounts("Debited Rs. 3,000.00:[EZ")).toMatchObject([{ digits: "3000.00", said: "rupee" }]);
    expect(readAmounts("Debited USD20.00:[EZ")).toMatchObject([{ digits: "20.00", said: "USD" }]);
    expect(readAmounts("Debited Rs. 3,000:[EZ")).toEqual([]);
    expect(readAmounts("at 14:05")).toEqual([]);
    expect(readAmounts("day 2: lunch 900")).toMatchObject([{ digits: "900" }]);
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
    // Two amounts for one thing.
    expect(readTold("paid 1,000 of 5,000", names)).toEqual({ unread: true, amount: "1000" });
    // A payment that did not go through, or a code (SAB-181).
    expect("unread" in readTold("Transaction declined LKR 820.00 at GREEN LEAF", names)).toBe(true);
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

const all = (text: string, n: TellNames = names) => {
  const r = readTold(text, n);
  if (!("entries" in r)) throw new Error(`not read: ${JSON.stringify(r)}`);
  return r.entries;
};
const unread = (text: string, n: TellNames = names) => "unread" in readTold(text, n);

describe("two things in one line (SAB-182)", () => {
  it("one head for both amounts, the app's name at the end left out", () => {
    const [a, b, ...more] = all("add bus money 60 for north bus and 680 for hill bus to setaside");
    expect(more).toEqual([]);
    expect(a).toMatchObject({ kind: "spend", amountMinor: 6_000, note: "North bus", potId: null });
    expect(b).toMatchObject({ kind: "spend", amountMinor: 68_000, note: "Hill bus", potId: null });
  });

  it("said to the app it is a spend from the pot, not more for the pot", () => {
    const n = { ...names, pots: [...names.pots, { id: "pot-bus", name: "Bus", currency: "LKR" }] };
    expect(all("add bus money 60 for north bus and 680 for hill bus to setaside", n)).toMatchObject([
      { kind: "spend", potId: "pot-bus", note: "North bus" },
      { kind: "spend", potId: "pot-bus", note: "Hill bus" },
    ]);
    expect(one("add 2000 to fuel in setaside")).toMatchObject({ kind: "pot", mode: "add" });
    expect(one("set aside 8000 for fuel in setaside")).toMatchObject({ kind: "pot", mode: "set" });
    expect(one("add 60 for north bus to setaside")).toMatchObject({ kind: "spend", note: "North bus" });
  });

  it("each part with its own words", () => {
    expect(all("lunch 900, Felix paid me 2,000")).toMatchObject([
      { kind: "spend", note: "Lunch", amountMinor: 90_000 },
      { kind: "gotBack", personId: "pd-felix", amountMinor: 200_000 },
    ]);
    expect(all("fuel 3000 and 500 for parking")).toMatchObject([
      { kind: "spend", potId: "pot-fuel" },
      { kind: "spend", potId: null, note: "Parking" },
    ]);
    expect(all("lunch 900, tea and cake 300")).toMatchObject([{ note: "Lunch" }, { note: "Tea cake" }]);
    expect(all("60 for bread and butter and 40 for milk")).toMatchObject([
      { note: "Bread butter", amountMinor: 6_000 },
      { note: "Milk", amountMinor: 4_000 },
    ]);
    expect(all("add 2000 to fuel and 3000 to groceries")).toMatchObject([
      { kind: "pot", potId: "pot-fuel", mode: "add" },
      { kind: "pot", potId: "pot-groc", mode: "add" },
    ]);
    expect(all("lent 2000 to Nimal and 500 to Felix")).toMatchObject([
      { kind: "lent", personName: "Nimal" },
      { kind: "lent", personName: "Felix" },
    ]);
  });

  it("a day, place or card said once goes to both, to check on the other", () => {
    expect(all("60 for bread and 40 for milk yesterday from wallet")).toMatchObject([
      { on: "2026-12-15", placeId: "pl-wallet", unsure: ["on", "placeId"] },
      { on: "2026-12-15", placeId: "pl-wallet", unsure: [] },
    ]);
    expect(all("60 for bread and 40 for milk with amex")).toMatchObject([
      { cardId: "card-amex", unsure: ["cardId"] },
      { cardId: "card-amex", unsure: [] },
    ]);
  });

  it("stays unread when a part is not clear", () => {
    expect(unread("2 buns and tea 300")).toBe(true);
    expect(unread("nimal paid me 1000 and felix 500")).toBe(true);
    expect(unread("lent 2000 to Nimal and 500 for lunch")).toBe(true);
    expect(unread("moved 5000 from main bank to wallet and 2000 to somewhere")).toBe(true);
    expect(unread("Your a/c debited Rs 900, avl balance Rs 5,000")).toBe(true);
  });

  it("one amount with an 'and' is one thing", () => {
    expect(one("bread and butter 300")).toMatchObject({ note: "Bread butter", amountMinor: 30_000 });
  });
});

describe("the day to give money back, and paying back (SAB-183)", () => {
  it("the day is not part of the name, and sets the pay back", () => {
    expect(one("i borrow 5000 from mother today is deadline to wallet")).toEqual({
      kind: "borrowed",
      personName: "Mother",
      amountMinor: 500_000,
      currency: "LKR",
      on: "2026-12-16",
      placeId: "pl-wallet",
      dueOn: "2026-12-16",
      unsure: [],
    });
  });

  // Today is Wednesday 2026-12-16.
  it.each([
    ["borrowed 5000 from Mother, pay back tomorrow", "2026-12-17"],
    ["borrowed 5000 from Mother to return on friday", "2026-12-18"],
    ["borrowed 5000 from Mother due wednesday", "2026-12-23"],
    ["borrowed 5000 from Mother due in 3 days", "2026-12-19"],
    ["borrowed 5000 from Mother due in 2 weeks", "2026-12-30"],
    ["borrowed 5000 from Mother due 30 dec", "2026-12-30"],
    ["borrowed 5000 from Mother until Jan 5th", "2027-01-05"],
    ["borrowed 5000 from Mother by the 5th", "2027-01-05"],
    ["borrowed 5000 from Mother, deadline 20/12", "2026-12-20"],
    ["borrowed 5000 from Mother, deadline 20/12/2026", "2026-12-20"],
    ["5000 borrowed from Mother, tomorrow is the deadline", "2026-12-17"],
  ])("%s → %s", (text, dueOn) => {
    expect(one(text)).toMatchObject({ kind: "borrowed", personName: "Mother", dueOn, amountMinor: 500_000 });
  });

  it("no such day, or no day: none is made up", () => {
    expect(one("borrowed 5000 from Mother")).not.toHaveProperty("dueOn");
    expect(one("borrowed 5000 from Mother yesterday")).not.toHaveProperty("dueOn");
    expect(one("borrowed 5000 from Mother, pay back soon")).toMatchObject({ unsure: ["dueOn"] });
    expect(one("borrowed 5000 from Mother due 31 feb")).toMatchObject({ unsure: ["dueOn"] });
  });

  it("money lent has its back-by day too", () => {
    expect(one("lent 2000 to Nimal back by friday")).toMatchObject({
      kind: "lent",
      personName: "Nimal",
      dueOn: "2026-12-18",
    });
  });

  const owing: TellNames = {
    ...names,
    owed: [
      { id: "pd-mother", name: "Mother", currency: "LKR" },
      { id: "pd-saman", name: "Saman", currency: "LKR" },
    ],
    paybacks: [
      { id: "c-late", name: "Mother", currency: "LKR", dueOn: "2026-12-20", leftMinor: 100_000 },
      { id: "c-mother", name: "Mother", currency: "LKR", dueOn: "2026-12-16", leftMinor: 500_000 },
    ],
  };

  it("no amount said: what is left on the pay back due first, to check", () => {
    expect(one("i paid back mother", owing)).toEqual({
      kind: "payment",
      commitmentId: "c-mother",
      amountMinor: 500_000,
      currency: "LKR",
      on: "2026-12-16",
      placeId: null,
      unsure: ["amountMinor"],
    });
  });

  it.each([
    ["paid mother back 2000 from wallet"],
    ["i returned 2000 to mother from wallet"],
    ["repaid mother 2000 from wallet"],
    ["gave back 2000 to mother from wallet"],
  ])("%s", (text) => {
    expect(one(text, owing)).toMatchObject({
      kind: "payment",
      commitmentId: "c-mother",
      amountMinor: 200_000,
      placeId: "pl-wallet",
      unsure: [],
    });
  });

  it("no pay back set aside yet: says so; nothing owed: unread, never a spend", () => {
    expect(readTold("i paid back saman 500", owing)).toEqual({ cant: "payback" });
    expect(unread("i paid back mother")).toBe(true);
    expect(unread("i paid back felix 500")).toBe(true);
  });

  it("the other way round stays money got back", () => {
    expect(one("felix paid back 1000", owing)).toMatchObject({ kind: "gotBack", personId: "pd-felix" });
    expect(one("felix paid me back 1000", owing)).toMatchObject({ kind: "gotBack" });
    expect(one("lunch with mother 500", owing)).toMatchObject({ kind: "spend" });
  });

  it("checkTold: a pay back is the user's own; a day before the cycle is not right", () => {
    expect(checkTold(one("i paid back mother", owing), owing)).toEqual([]);
    expect(checkTold(one("i paid back mother", owing), names)).toEqual(["commitmentId"]);
    const e = one("borrowed 5000 from Mother due tomorrow");
    expect(checkTold(e, names)).toEqual([]);
    expect(checkTold({ ...e, dueOn: "2026-11-01" } as typeof e, names)).toEqual(["dueOn"]);
  });
});

describe("change the amount of a spend entered already (SAB-184)", () => {
  const spend = (id: string, name: string, amountMinor: number, on: string, currency = "LKR") => ({
    id,
    name,
    amountMinor,
    on,
    currency,
  });
  const n: TellNames = {
    ...names,
    pots: [...names.pots, { id: "pot-bus", name: "Bus", currency: "LKR" }],
    // Newest first.
    spends: [
      spend("s-hill2", "Hill bus", 68_000, "2026-12-16"),
      spend("s-north", "North bus", 6_000, "2026-12-16"),
      spend("s-lunch", "Lunch at the lake", 90_000, "2026-12-15"),
      spend("s-hill1", "Hill bus", 65_000, "2026-12-14"),
      spend("s-app", "Map app", 500, "2026-12-14", "USD"),
    ],
  };

  it("finds it by its note, not the pot in its name", () => {
    expect(one("change north bus to 70", n)).toEqual({
      kind: "edit",
      spendId: "s-north",
      amountMinor: 7_000,
      currency: "LKR",
      on: "2026-12-16",
      placeId: null,
      more: 0,
      unsure: [],
    });
    expect(one("change the lunch to 950", n)).toMatchObject({ spendId: "s-lunch" });
    expect(one("map app should be $6", n)).toMatchObject({ spendId: "s-app", amountMinor: 600 });
  });

  it("several fit: the newest, to check; a day or the old amount picks one", () => {
    expect(one("change hill bus to 700", n)).toMatchObject({
      spendId: "s-hill2",
      more: 1,
      unsure: ["spendId"],
    });
    expect(one("change monday hill bus to 700", n)).toMatchObject({
      spendId: "s-hill1",
      more: 0,
      unsure: [],
    });
    expect(one("change hill bus from 650 to 700", n)).toMatchObject({
      spendId: "s-hill1",
      amountMinor: 70_000,
    });
    expect(one("change 650 to 700", n)).toMatchObject({ spendId: "s-hill1", unsure: [] });
  });

  it("nothing that fits, or no new amount: still says it can't", () => {
    expect(readTold("change the taxi to 700", n)).toEqual({ cant: "edit" });
    expect(readTold("change hill bus", n)).toEqual({ cant: "edit" });
    expect(readTold("delete hill bus", n)).toEqual({ cant: "edit" });
    expect(readTold("change 1 to 700", n)).toEqual({ cant: "edit" });
  });

  it("pots and new spends stay as they were", () => {
    expect(one("change fuel pot to 8000", n)).toMatchObject({ kind: "pot", potId: "pot-fuel" });
    expect(one("change bus to 8000", n)).toMatchObject({ kind: "pot", potId: "pot-bus" });
    expect(one("hill bus 700", n)).toMatchObject({ kind: "spend" });
  });

  it("checkTold: only the user's own spend", () => {
    const e = one("change north bus to 70", n);
    expect(checkTold(e, n)).toEqual([]);
    expect(checkTold({ ...e, spendId: "x" } as typeof e, n)).toEqual(["spendId"]);
  });
});

describe("a request with no amount is not a spend (SAB-195)", () => {
  it.each([
    "please turn my budget into a song every monday",
    "show me last month as a chart",
    "Can you draw a picture of my week",
    "could you please send me a summary on fridays",
    "I want a darker screen at night",
    "make the buttons bigger",
  ])("unread: %s", (text) => {
    expect(readTold(text, names)).toEqual({ unread: true, amount: null });
  });

  it.each([
    ["groceries at the market", "Market"],
    ["coffee with a friend", "Coffee friend"],
    ["please add lunch", "Lunch"],
    ["can you add lunch", null],
    ["show tickets with a friend", null],
    ["send flowers home", null],
    ["i want to buy lunch", null],
    ["show my groceries", null],
    ["make up from the wallet", null],
    ["can you put lunch on visa", null],
  ])("still a spend to finish: %s", (text, note) => {
    const e = one(text);
    expect(e).toMatchObject({ kind: "spend", amountMinor: null });
    if (note) expect(e).toMatchObject({ note });
  });

  it("a bill with no amount and a request with an amount stay as they were", () => {
    expect(one("paid rent")).toMatchObject({ kind: "payment", commitmentId: "c-rent", amountMinor: null });
    expect(one("can you add lunch 900")).toMatchObject({ kind: "spend", amountMinor: 90000 });
    expect(one("make the cake 1500")).toMatchObject({ kind: "spend", amountMinor: 150000 });
  });
});

describe("a question about what the app did is not a spend (SAB-199)", () => {
  it.each([
    ["i think you haven't counted the 40 bank charge right?", "40"],
    ["you havent added the 300 tea?", "300"],
    ["You didn’t save the lunch?", null],
    ["did you put 2000 in groceries?", "2000"],
    ["why is fuel 500 short?", "500"],
    ["How much is left in groceries?", null],
    ["what's this 750 from yesterday ?", "750"],
  ])("unread: %s", (text, amount) => {
    expect(readTold(text, names)).toEqual({ unread: true, amount });
  });

  it.each([
    ["lunch 900?", 90000],
    ["can you add lunch 900?", 90000],
    ["could you record 300 for tea?", 30000],
    ["bank charge 40", 4000],
    ["paid 40 bank charge", 4000],
    ["whatever snacks 200?", 20000],
    ["you missed lunch 900", 90000],
  ])("still a spend: %s", (text, amountMinor) => {
    expect(one(text)).toMatchObject({ kind: "spend", amountMinor });
  });
});

describe("the time said for a spend (SAB-204)", () => {
  const all = (text: string) => {
    const r = readTold(text, names);
    if (!("entries" in r)) throw new Error(`not read: ${JSON.stringify(r)}`);
    return r.entries;
  };

  it.each([
    ["lunch 650 from wallet at 13:05", "13:05"],
    ["13:05 lunch 650 from wallet", "13:05"],
    ["lunch 650 from wallet at 9:30 pm", "21:30"],
    ["lunch 650 from wallet at 9:30pm", "21:30"],
    ["lunch at 9:30 p.m. 650 from wallet", "21:30"],
    ["lunch 650 from wallet at 12:10 AM", "00:10"],
    ["lunch 650 from wallet at 14:15:30", "14:15"],
  ])("kept, and not in the note: %s", (text, at) => {
    expect(one(text)).toMatchObject({
      kind: "spend",
      amountMinor: 65_000,
      placeId: "pl-wallet",
      note: "Lunch",
      at,
    });
  });

  it("two spends in one line keep their own", () => {
    expect(all("lunch out 650 from wallet at 13:05, bank charge 25 from main bank at 13:06")).toMatchObject([
      { amountMinor: 65_000, placeId: "pl-wallet", note: "Lunch out", at: "13:05" },
      { amountMinor: 2_500, placeId: "pl-bank", note: "Bank charge", at: "13:06" },
    ]);
    expect(all("lunch 650 at 13:05, tea and cake 300 at 4:10 pm")).toMatchObject([
      { note: "Lunch", at: "13:05" },
      { note: "Tea cake", at: "16:10" },
    ]);
    // Between commas, a time belongs to the amount before it, unless that has one.
    expect(all("lunch 650, 13:05, tea 300, 13:06")).toMatchObject([
      { note: "Lunch", at: "13:05" },
      { note: "Tea", at: "13:06" },
    ]);
    expect(all("13:05, lunch 650, 13:06, tea 300")).toMatchObject([
      { note: "Lunch", at: "13:05" },
      { note: "Tea", at: "13:06" },
    ]);
  });

  it.each([
    ["lunch 650 at 13:05, tea 300", "13:05", undefined],
    ["lunch 650, tea 300 at 13:05", undefined, "13:05"],
    ["at 13:05 bus money 60 for north bus and 680 for hill bus", "13:05", undefined],
    ["bus money 60 for north bus and 680 for hill bus at 13:05", undefined, "13:05"],
  ])("said for one, not copied to the other: %s", (text, first, second) => {
    expect(all(text).map((e) => (e.kind === "spend" ? e.at : null))).toEqual([first, second]);
  });

  it.each(["lunch 650", "lunch 650 at 25:70", "lunch 650 at 13:75", "lunch 650 from 13:05 to 14:10"])(
    "none, an impossible one, or two for one spend: no time: %s",
    (text) => {
      const e = one(text);
      expect(e).toMatchObject({ kind: "spend", amountMinor: 65_000, note: "Lunch" });
      expect(e).not.toHaveProperty("at");
    },
  );

  it("a time alone is no amount", () => {
    expect(one("lunch at 13:05")).toMatchObject({ amountMinor: null, note: "Lunch", at: "13:05" });
  });

  it("other kinds keep none", () => {
    expect(one("paid rent 45,000 at 13:05")).not.toHaveProperty("at");
    expect(one("Felix paid me back 2,000 at 13:05")).not.toHaveProperty("at");
  });

  it("tells a spend that is in already", () => {
    const bank = {
      id: "s1",
      spentOn: names.today,
      spentAt: "13:01",
      currency: "LKR",
      amountMinor: 65_000,
      note: "Green Leaf",
      cardId: null,
      placeId: "pl-wallet",
    };
    expect(sameSpend(one("lunch 650 from wallet at 13:05"), [bank])).toBe(bank);
    expect(sameSpend(one("lunch 650 from wallet at 15:05"), [bank])).toBeNull();
  });
});

// A pot is never guessed from what was bought: the card offers the pots to tap instead (SAB-215).
describe("a spend goes to a pot only when its name is said (SAB-209)", () => {
  const food: TellNames = {
    ...names,
    pots: [...names.pots, { id: "pot-eat", name: "eat out", currency: "LKR" }],
  };

  it("food with no pot said is Free money, and not marked as unsure", () => {
    const e = one("add 650 egg hoppers from wallet", food);
    expect(e).toMatchObject({
      kind: "spend",
      amountMinor: 65_000,
      potId: null,
      note: "Egg hoppers",
      placeId: "pl-wallet",
    });
    expect(e.unsure).not.toContain("potId");
  });

  it("the pot's name said puts it there", () => {
    expect(one("eat out 650 egg hoppers from wallet", food)).toMatchObject({
      kind: "spend",
      amountMinor: 65_000,
      potId: "pot-eat",
      placeId: "pl-wallet",
    });
  });

  it("a thing it does not know stays Free money", () => {
    const e = one("blue widget 650", food);
    expect(e).toMatchObject({ kind: "spend", potId: null, note: "Blue widget" });
    expect(e.unsure).not.toContain("potId");
  });
});

describe('"no place" and "from free money" said (SAB-219)', () => {
  it("the ticket's words: No place, Free money, and neither in the note", () => {
    expect(one("small cash spend 70 yesterday from free money, no place")).toEqual({
      kind: "spend",
      amountMinor: 7_000,
      currency: "LKR",
      on: "2026-12-15",
      placeId: null,
      noPlace: true,
      potId: null,
      cardId: null,
      note: "Small cash spend",
      oneOff: false,
      unsure: [],
    });
  });

  it.each([
    "tea 70 no place",
    "tea 70, no place",
    "tea no-place 70",
    "No place: tea 70",
    "tea 70 from no place",
    "tea 70 not from a place",
    "tea 70 not from any place",
    "tea 70 without a place",
    "tea 70\nno place",
    "no place\ntea 70",
    "tea 70; no place",
  ])("%s", (text) => {
    expect(one(text)).toMatchObject({
      kind: "spend",
      amountMinor: 7_000,
      placeId: null,
      noPlace: true,
      note: "Tea",
      unsure: [],
    });
  });

  it("not said stays not said, so the usual place is used", () => {
    expect(one("tea 70")).not.toHaveProperty("noPlace");
    expect(one("tea 70 from wallet")).not.toHaveProperty("noPlace");
    for (const text of ["no place like home cafe 500", "no place to park fine 500"])
      expect(one(text), text).not.toHaveProperty("noPlace");
  });

  it.each([
    "tea 70 from free money",
    "tea 70 free money",
    "tea from my free money 70",
    "tea 70 out of free money",
  ])("%s: no pot, out of the note", (text) => {
    const e = one(text);
    expect(e).toMatchObject({ kind: "spend", potId: null, placeId: null, note: "Tea", unsure: [] });
    expect(e).not.toHaveProperty("noPlace");
  });

  it("free money said wins over a pot's word, which stays in the note", () => {
    expect(one("fuel 900 from free money from wallet")).toMatchObject({
      kind: "spend",
      potId: null,
      placeId: "pl-wallet",
      note: "Fuel",
    });
    expect(one("fuel 900 not from free money")).toMatchObject({ potId: "pot-fuel" });
  });

  it("adding to a pot from free money is still that", () => {
    const e = one("add 500 from free money to fuel, no place");
    expect(e).toMatchObject({ kind: "pot", potId: "pot-fuel", mode: "add", amountMinor: 50_000 });
    expect(e).not.toHaveProperty("noPlace");
  });

  it("a place said too is asked about; a card pays from no place anyway", () => {
    expect(one("tea 70 from wallet no place")).toMatchObject({
      placeId: null,
      noPlace: true,
      note: "Tea",
      unsure: ["placeId"],
    });
    const e = one("tea 70 visa no place");
    expect(e).toMatchObject({ cardId: "card-visa", placeId: null, note: "Tea" });
    expect(e).not.toHaveProperty("noPlace");
  });

  it("the user's own names win", () => {
    const own = {
      ...names,
      places: [...names.places, { id: "pl-no", name: "No place", currency: "LKR" }],
      pots: [...names.pots, { id: "pot-free", name: "Free money fun", currency: "LKR" }],
    };
    expect(one("tea 70 from no place", own)).toMatchObject({ placeId: "pl-no", note: "Tea" });
    expect(one("tea 70 from no place", own)).not.toHaveProperty("noPlace");
    expect(one("tea 70 free money fun", own)).toMatchObject({ potId: "pot-free", note: "Tea" });
    expect(one("tea 70 from free money", own)).toMatchObject({ potId: null, note: "Tea" });
  });

  it("money in, people, a bill, a pay back and savings", () => {
    const back: TellNames = {
      ...names,
      owed: [{ id: "pd-mara", name: "Mara", currency: "LKR" }],
      paybacks: [{ id: "c-mara", name: "Mara", currency: "LKR", dueOn: "2026-12-20", leftMinor: 50_000 }],
    };
    const said = { placeId: null, noPlace: true };
    expect(one("received 500 logo job, no place")).toMatchObject({
      kind: "income",
      note: "Logo job",
      ...said,
    });
    expect(one("lent 500 no place to Nimal")).toMatchObject({ kind: "lent", personName: "Nimal", ...said });
    expect(one("lent 500 to Nimal no place")).toMatchObject({ kind: "lent", personName: "Nimal", ...said });
    expect(one("borrowed 500 from Nimal into no place")).toMatchObject({
      kind: "borrowed",
      personName: "Nimal",
      ...said,
    });
    expect(one("felix paid me back 500 no place")).toMatchObject({ kind: "gotBack", ...said });
    expect(one("paid rent 500 no place")).toMatchObject({ kind: "payment", commitmentId: "c-rent", ...said });
    expect(one("paid mara back 500 no place", back)).toMatchObject({
      kind: "payment",
      commitmentId: "c-mara",
      ...said,
    });
    expect(one("moved 500 to savings no place")).toMatchObject({
      kind: "savings",
      direction: "put_in",
      ...said,
    });
  });

  it("several in one line: each its own, said once it goes to the others to check", () => {
    const all = (text: string) => {
      const r = readTold(text, names);
      if (!("entries" in r)) throw new Error("not read");
      return r.entries;
    };
    expect(all("tea 70 and bun 50, no place")).toMatchObject([
      { note: "Tea", noPlace: true, unsure: ["placeId"] },
      { note: "Bun", noPlace: true, unsure: [] },
    ]);
    const two = all("tea 70 no place, bun 50 from wallet");
    expect(two).toMatchObject([
      { note: "Tea", noPlace: true },
      { note: "Bun", placeId: "pl-wallet" },
    ]);
    expect(two[1]).not.toHaveProperty("noPlace");
    expect(all("tea 70, no place, bun 50 from wallet")).toMatchObject([
      { note: "Tea", noPlace: true },
      { note: "Bun", placeId: "pl-wallet" },
    ]);
    expect(all("tea 70 no place, cake and juice 300 from wallet")).toMatchObject([
      { note: "Tea", noPlace: true },
      { note: "Cake juice", placeId: "pl-wallet" },
    ]);
  });

  it("no place before them all goes to each, but not to one that names its own", () => {
    const r = readTold("no place, bus money 60 for north bus and 80 for hill bus from wallet", names);
    if (!("entries" in r)) throw new Error("not read");
    expect(r.entries).toMatchObject([
      { amountMinor: 6_000, placeId: null, noPlace: true },
      { amountMinor: 8_000, placeId: "pl-wallet" },
    ]);
    expect(r.entries[1]).not.toHaveProperty("noPlace");
  });

  it('"cash spend" says what it was when no place was said, so it stays in the note', () => {
    const own = { ...names, places: [...names.places, { id: "pl-cash", name: "Cash", currency: "LKR" }] };
    for (const mine of [names, own]) {
      expect(one("small cash spend 70 from free money, no place", mine)).toMatchObject({
        note: "Small cash spend",
      });
      expect(one("no place, 70 cash spend", mine)).toMatchObject({ note: "Cash spend", noPlace: true });
      // A verb, or how it was paid: left out as on any line.
      expect(one("spend 70 tea no place", mine)).toMatchObject({ note: "Tea" });
      expect(one("tea 70 cash, no place", mine)).toMatchObject({ note: "Tea" });
      // No place not said: as before.
      expect(one("small cash spend 70", mine)).toMatchObject({ note: "Small" });
      expect(one("small cash spend 70 from free money", mine)).toMatchObject({ note: "Small" });
      expect(one("spend 70 tea", mine)).toMatchObject({ note: "Tea" });
      expect(one("tea 70 cash", mine)).toMatchObject({ note: "Tea" });
    }
  });

  it('a place called Cash is not picked from "cash" when no place was said', () => {
    const own = { ...names, places: [...names.places, { id: "pl-cash", name: "Cash", currency: "LKR" }] };
    const e = one("small cash spend 40 yesterday from free money, no place", own);
    expect(e).toMatchObject({
      placeId: null,
      noPlace: true,
      potId: null,
      note: "Small cash spend",
      unsure: [],
    });
    expect(one("small cash spend 40", own)).toMatchObject({ placeId: "pl-cash" });
  });

  it("the words alone are nothing to enter", () => {
    expect(readTold("no place", names)).toEqual({ unread: true, amount: null });
    expect(readTold("from free money, no place", names)).toEqual({ unread: true, amount: null });
  });
});
