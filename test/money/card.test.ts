import { describe, expect, it } from "vitest";
import {
  appCountsMinor,
  type CardEntry,
  type ClosingEntries,
  type CommitmentEntry,
  type CycleEntries,
  cardBalanceMinor,
  cardBillFillMinor,
  cardCredit,
  cardInHand,
  checkCard,
  checkSpend,
  freeMoney,
  heldForCardsMinor,
  isCardLimit,
  leftoverOf,
  type PaymentEntry,
  type SpendEntry,
  salaryDayDrafts,
  salaryDayGapMinor,
  setAsideMinor,
  usualDayWords,
} from "../../src/money";

// Item 18 · Cards and card balance (spec 9, 6). Each case names the rule it checks (spec 16).

const SALARY = "2026-11-30";
const CARD: CardEntry = { id: "visa", currency: "LKR", archived: false, earlierMinor: 0 };

const cardSpend = (amountMinor: number, cardId: string | null = "visa", potId?: string): SpendEntry => ({
  spentOn: "2026-11-10",
  currency: "LKR",
  amountMinor,
  cardId,
  ...(potId ? { potId } : {}),
});

const paid = (amountMinor: number, currency = "LKR"): PaymentEntry => ({
  amountMinor,
  currency,
  paidOn: "2026-11-15",
});

const cardBill = (
  plannedMinor: number,
  payments: PaymentEntry[] = [],
  state: CommitmentEntry["state"] = "open",
  cardId = "visa",
): CommitmentEntry & { id: string; kind: string; cardId: string } => ({
  id: `bill-${cardId}-${plannedMinor}`,
  kind: "card_bill",
  cardId,
  dueOn: "2026-11-25",
  currency: "LKR",
  plannedMinor,
  state,
  payments,
});

/** Rs 100,000 to spend. */
function cycle(spends: SpendEntry[], commitments: CommitmentEntry[] = []): CycleEntries {
  return {
    spendingCurrency: "LKR",
    expectedSalaryOn: SALARY,
    startedOn: "2026-11-01",
    incomes: [{ kind: "salary", currency: "LKR", amountMinor: 10_000_000, toSavingsMinor: 0 }],
    spends,
    commitments,
  };
}

describe("card spend (spec 9)", () => {
  it("lowers free money the day it is made, like cash", () => {
    expect(freeMoney(cycle([cardSpend(500_000)]))).toBe(9_500_000);
    expect(freeMoney(cycle([cardSpend(500_000)]), "2026-11-10")).toBe(10_000_000);
  });

  it("adds to its card's balance; a cash spend does not", () => {
    const spends = [cardSpend(500_000), cardSpend(200_000), cardSpend(300_000, null)];
    expect(cardBalanceMinor(CARD, spends, [])).toBe(700_000);
  });

  it("counts the balance from ended cycles too", () => {
    expect(cardBalanceMinor({ ...CARD, earlierMinor: 400_000 }, [cardSpend(100_000)], [])).toBe(500_000);
  });

  it("from a pot comes out of the pot first, and still adds to the card", () => {
    const pots = [{ id: "food", currency: "LKR", amountMinor: 300_000, archived: false }];
    const entries = { ...cycle([cardSpend(400_000, "visa", "food")]), pots };
    // Rs 3,000 set aside for the pot, Rs 1,000 past it from free money.
    expect(freeMoney(entries)).toBe(10_000_000 - 300_000 - 100_000);
    expect(cardBalanceMinor(CARD, entries.spends, [])).toBe(400_000);
  });

  it("beyond free money is overspend", () => {
    expect(freeMoney(cycle([cardSpend(12_000_000)]))).toBe(-2_000_000);
  });
});

describe("card bill (spec 9)", () => {
  it("is not set aside: its money is already out of free money as card spends", () => {
    const entries = cycle([cardSpend(500_000)], [cardBill(500_000)]);
    expect(freeMoney(entries)).toBe(9_500_000);
    expect(setAsideMinor(entries.commitments ?? [], SALARY, "LKR")).toBe(0);
  });

  it("paying it does not lower free money again, in full or in part", () => {
    const full = cycle([cardSpend(500_000)], [cardBill(500_000, [paid(500_000)], "finished")]);
    const part = cycle([cardSpend(500_000)], [cardBill(500_000, [paid(200_000)])]);
    expect(freeMoney(full)).toBe(9_500_000);
    expect(freeMoney(part)).toBe(9_500_000);
  });

  it("payments take the balance down; the rest stays owed", () => {
    const bills = [cardBill(500_000, [paid(200_000)])];
    expect(cardBalanceMinor(CARD, [cardSpend(500_000)], bills)).toBe(300_000);
  });

  it("only its own card's bills take its balance down", () => {
    const bills = [cardBill(500_000, [paid(200_000)], "open", "amex")];
    expect(cardBalanceMinor(CARD, [cardSpend(500_000)], bills)).toBe(500_000);
  });

  it("is filled from the balance, less what other open bills of the card still owe", () => {
    expect(cardBillFillMinor(700_000, [])).toBe(700_000);
    expect(cardBillFillMinor(700_000, [cardBill(300_000, [paid(100_000)])])).toBe(500_000);
    expect(cardBillFillMinor(200_000, [cardBill(300_000)])).toBe(0);
  });

  it("with all the card's open bills, gives what was spent since and is in no bill yet (SAB-108)", () => {
    // A bill of Rs 500 made early, then Rs 300 more spent on the card: Rs 300 is in no bill.
    expect(cardBillFillMinor(80_000, [cardBill(50_000)])).toBe(30_000);
    // Part paid: the balance went down with the payment, still Rs 300 behind.
    expect(cardBillFillMinor(60_000, [cardBill(50_000, [paid(20_000)])])).toBe(30_000);
    // A bill raised by hand above the balance: nothing behind.
    expect(cardBillFillMinor(80_000, [cardBill(90_000)])).toBe(0);
  });

  it("is left out of the salary-day gap", () => {
    const gap = salaryDayGapMinor({
      commitments: [cardBill(5_000_000)],
      pots: [],
      salaryMinor: 1_000_000,
      expectedSalaryOn: SALARY,
      currency: "LKR",
    });
    expect(gap).toBe(0);
  });
});

describe("held money at cycle end (spec 6)", () => {
  it("is not leftover", () => {
    const entries: ClosingEntries = {
      ...cycle([cardSpend(500_000)], [cardBill(500_000)]),
      commitments: [cardBill(500_000)],
    };
    expect(leftoverOf(entries, [{ id: "bill-visa-500000", choice: "carry" }]).leftoverMinor).toBe(9_500_000);
  });

  it("a dropped or carried card bill adds nothing to the leftover or the money carried", () => {
    const entries: ClosingEntries = { ...cycle([cardSpend(500_000)]), commitments: [cardBill(500_000)] };
    const dropped = leftoverOf(entries, [{ id: "bill-visa-500000", choice: "drop" }]);
    const carried = leftoverOf(entries, [{ id: "bill-visa-500000", choice: "carry" }]);
    expect(dropped.droppedMinor).toBe(0);
    expect(dropped.leftoverMinor).toBe(9_500_000);
    expect(carried.carriedMinor).toBe(0);
  });

  it("held for cards: what the cards in that currency owe (never below zero)", () => {
    const usd: CardEntry = { id: "usd", currency: "USD", archived: false, earlierMinor: 9_000 };
    const credit: CardEntry = { id: "credit", currency: "LKR", archived: false, earlierMinor: -50_000 };
    const held = heldForCardsMinor([CARD, usd, credit], [cardSpend(500_000)], [], "LKR");
    expect(held).toBe(500_000);
  });
});

describe("checks", () => {
  const ctx = { spendingCurrency: "LKR", salaryCurrency: "USD" };

  it("a card has a name and one of the user's currencies", () => {
    expect(checkCard({ name: "Visa", currency: "USD" }, ctx)).toEqual([]);
    expect(checkCard({ name: " ", currency: "EUR" }, ctx)).toEqual(["name", "currency"]);
  });

  it("a card spend uses a card in use, in the spend's currency", () => {
    const base = {
      amountMinor: 1_000,
      spentOn: "2026-11-10",
      currency: "LKR",
    };
    const sctx = {
      ...ctx,
      today: "2026-11-16",
      cycleStartedOn: "2026-11-01",
      cards: [CARD, { ...CARD, id: "usd", currency: "USD" }, { ...CARD, id: "old", archived: true }],
    };
    expect(checkSpend({ ...base, cardId: "visa" }, sctx)).toEqual([]);
    expect(checkSpend({ ...base, cardId: "usd" }, sctx)).toEqual(["card"]);
    expect(checkSpend({ ...base, cardId: "old" }, sctx)).toEqual(["card"]);
    expect(checkSpend({ ...base, cardId: "old" }, { ...sctx, keepCardId: "old" })).toEqual([]);
    expect(checkSpend({ ...base, cardId: "nope" }, sctx)).toEqual(["card"]);
  });
});

describe("salary day step 4 (spec 6, 9)", () => {
  const template = {
    id: "t-visa",
    name: "Visa bill",
    kind: "card_bill" as const,
    currency: "LKR",
    usualAmountMinor: 1,
    usualDay: 5,
    active: true,
    cardId: "visa",
  };

  it("an Every cycle card bill is filled from its card, not the last amount", () => {
    const rows = salaryDayDrafts({
      recurring: [template],
      comingUp: [],
      startedOn: "2026-11-25",
      cardFill: () => 700_000,
    });
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "card_bill",
        cardId: "visa",
        plannedMinor: 700_000,
        dueOn: "2026-12-05",
        everyCycle: true,
      }),
    ]);
  });

  it("is left out when the card owes nothing", () => {
    const rows = salaryDayDrafts({
      recurring: [template],
      comingUp: [],
      startedOn: "2026-11-25",
      cardFill: () => 0,
    });
    expect(rows).toEqual([]);
  });

  it("a day-31 card bill falls on each month's last day when shorter (SAB-107)", () => {
    const on31 = { ...template, usualDay: 31 };
    const due = (startedOn: string) =>
      salaryDayDrafts({ recurring: [on31], comingUp: [], startedOn, cardFill: () => 700_000 })[0]?.dueOn;
    expect(due("2026-12-25")).toBe("2026-12-31");
    expect(due("2027-01-25")).toBe("2027-01-31");
    expect(due("2027-02-25")).toBe("2027-02-28");
    expect(due("2028-02-25")).toBe("2028-02-29");
    expect(due("2027-04-25")).toBe("2027-04-30");
    // Salary late, after the month's last day: the next month's.
    expect(due("2027-03-01")).toBe("2027-03-31");
  });

  it("the bill due after salary day carries on as it is; the next salary day fills from the card (SAB-107)", () => {
    const on31 = { ...template, usualDay: 31 };
    const dec31 = {
      ...cardBill(300_000),
      dueOn: "2026-12-31",
      recurringId: "t-visa",
      name: "Visa bill",
      kind: "card_bill" as const,
    };
    const dec25 = salaryDayDrafts({
      recurring: [on31],
      comingUp: [dec31],
      startedOn: "2026-12-25",
      cardFill: () => 0,
    });
    expect(dec25).toEqual([
      expect.objectContaining({
        dueOn: "2026-12-31",
        plannedMinor: 300_000,
        carriedFromId: "bill-visa-300000",
      }),
    ]);
    const jan25 = salaryDayDrafts({
      recurring: [on31],
      comingUp: [],
      startedOn: "2027-01-25",
      cardFill: () => 123_400,
    });
    expect(jan25).toEqual([expect.objectContaining({ dueOn: "2027-01-31", plannedMinor: 123_400 })]);
  });

  it("a coming-up card bill carries on with its card and stands in for the template", () => {
    const comingUp = {
      ...cardBill(300_000),
      dueOn: "2026-12-05",
      recurringId: "t-visa",
      name: "Visa bill",
      kind: "card_bill" as const,
    };
    const rows = salaryDayDrafts({
      recurring: [template],
      comingUp: [comingUp],
      startedOn: "2026-11-25",
      cardFill: () => 700_000,
    });
    expect(rows).toEqual([
      expect.objectContaining({ cardId: "visa", plannedMinor: 300_000, carriedFromId: "bill-visa-300000" }),
    ]);
  });
});

describe("Every cycle day words (SAB-107)", () => {
  it("names the day, and the month's last day past the 28th", () => {
    expect(usualDayWords(15)).toBe("on the 15th of each month");
    expect(usualDayWords(1)).toBe("on the 1st of each month");
    expect(usualDayWords(3)).toBe("on the 3rd of each month");
    expect(usualDayWords(12)).toBe("on the 12th of each month");
    expect(usualDayWords(22)).toBe("on the 22nd of each month");
    expect(usualDayWords(31)).toBe("on the 31st of each month, or the month's last day when it is shorter");
    expect(usualDayWords(Number.NaN)).toBe("on its day of the month");
  });
});

// SAB-211: an optional card limit and the credit left on the card.
describe("credit left on a card (spec 9)", () => {
  it("is the limit less the card balance", () => {
    expect(cardCredit(20_000_000, 6_240_000)).toEqual({ leftMinor: 13_760_000, overMinor: 0, used: 0.312 });
  });

  it("is not known without a limit, also on a copy saved before limits", () => {
    expect(cardCredit(null, 6_240_000)).toBeNull();
    expect(cardCredit(undefined, 6_240_000)).toBeNull();
  });

  it("is zero, not over, exactly at the limit", () => {
    expect(cardCredit(20_000_000, 20_000_000)).toEqual({ leftMinor: 0, overMinor: 0, used: 1 });
  });

  it("is over by what the balance is past the limit, and never below zero", () => {
    expect(cardCredit(20_000_000, 20_150_000)).toEqual({ leftMinor: 0, overMinor: 150_000, used: 1 });
  });

  it("is the limit and the credit on a card in credit", () => {
    expect(cardCredit(20_000_000, -200_000)).toEqual({ leftMinor: 20_200_000, overMinor: 0, used: 0 });
  });

  it("a limit is above zero in whole minor units, or none", () => {
    for (const good of [null, 1, 20_000_000]) expect(isCardLimit(good)).toBe(true);
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 60, "5", undefined]) expect(isCardLimit(bad)).toBe(false);
    const ctx = { salaryCurrency: "LKR", spendingCurrency: "LKR" };
    expect(checkCard({ name: "Visa", currency: "LKR", limitMinor: 0 }, ctx)).toEqual(["limit"]);
    expect(checkCard({ name: "Visa", currency: "LKR", limitMinor: null }, ctx)).toEqual([]);
    expect(checkCard({ name: "Visa", currency: "LKR" }, ctx)).toEqual([]);
  });

  it("never adds to money: free money, held for cards and what the app counts stay the same", () => {
    const bills = [cardBill(1_000_000)];
    const entries = cycle([cardSpend(6_240_000), cardSpend(50_000, null)], bills);
    const all = (card: CardEntry) => ({
      free: freeMoney(entries),
      setAside: setAsideMinor(bills, SALARY, "LKR"),
      held: heldForCardsMinor([card], entries.spends, bills, "LKR"),
      counts: appCountsMinor({ entries, savings: [], cards: [card] }, "LKR"),
      balance: cardBalanceMinor(card, entries.spends, bills),
    });
    for (const limitMinor of [1, 5_000_000, 20_000_000]) {
      expect(all({ ...CARD, limitMinor } as CardEntry)).toEqual(all(CARD));
    }
  });
});

describe("the card shown big on Today (SAB-210)", () => {
  const k = (id: string, more: { archived?: boolean; lastSpend?: string | null } = {}) => ({
    id,
    archived: false,
    lastSpend: null,
    ...more,
  });
  const s = (createdAt: number | undefined, spentOn: string, cardId: string | null) => ({
    createdAt,
    spentOn,
    cardId,
  });
  const T = 1_794_000_000_000;

  it("is the one with the newest card spend: its day, then when it was entered", () => {
    const cards = [k("a"), k("b"), k("c")];
    expect(cardInHand(cards, [s(T, "2026-11-10", "b"), s(T + 1, "2026-11-09", "c")])?.id).toBe("b");
    expect(cardInHand(cards, [s(T, "2026-11-10", "b"), s(T + 1, "2026-11-10", "c")])?.id).toBe("c");
    expect(cardInHand(cards, [s(T, "2026-11-10", "b"), s(T + 1, "2026-11-11", null)])?.id).toBe("b");
  });

  it("counts a spend not sent yet as the newest of its day", () => {
    const cards = [k("a"), k("b")];
    expect(cardInHand(cards, [s(T, "2026-11-10", "a"), s(undefined, "2026-11-10", "b")])?.id).toBe("b");
    expect(cardInHand(cards, [s(T, "2026-11-11", "a"), s(undefined, "2026-11-10", "b")])?.id).toBe("a");
  });

  it("knows the last spend of the cycles before, so a new cycle keeps the same card", () => {
    const cards = [k("a", { lastSpend: `2026-10-01 ${T}` }), k("b", { lastSpend: `2026-10-20 ${T}` })];
    expect(cardInHand(cards, [])?.id).toBe("b");
    expect(cardInHand(cards, [s(T, "2026-11-10", "a")])?.id).toBe("a");
  });

  it("is the first added with no card spends, never one not in use, and none with no cards", () => {
    expect(cardInHand([k("a"), k("b")], [])?.id).toBe("a");
    expect(cardInHand([k("a", { archived: true }), k("b")], [s(T, "2026-11-10", "a")])?.id).toBe("b");
    expect(cardInHand([k("a", { archived: true })], [])).toBeNull();
    expect(cardInHand([], [])).toBeNull();
  });
});
