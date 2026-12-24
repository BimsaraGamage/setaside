import { describe, expect, it } from "vitest";
import {
  type CommitmentEntry,
  type CycleEntries,
  freeMoney,
  type PaymentEntry,
  paidTotals,
  paymentsMade,
  todayView,
} from "../../src/money";

// SAB-171 · A payment made today is easy to find. The payments are listed and summed apart from spends.

const TODAY = "2026-11-14";
const YESTERDAY = "2026-11-13";

const pay = (amountMinor: number, paidOn = TODAY, currency = "LKR", coversMinor?: number): PaymentEntry => ({
  amountMinor,
  currency,
  paidOn,
  coversMinor,
});

const one = (
  name: string,
  payments: PaymentEntry[],
  more: Partial<CommitmentEntry> = {},
): CommitmentEntry & { name: string } => ({
  name,
  dueOn: "2026-11-20",
  currency: "LKR",
  plannedMinor: 4_000_000,
  state: "open",
  kind: "bill",
  payments,
  ...more,
});

const lines = (list: ReturnType<typeof paymentsMade<ReturnType<typeof one>>>) =>
  list.map((x) => [x.commitment.name, x.payment.amountMinor, x.part]);

describe("payments made (spec 10)", () => {
  it("a part payment is a part; the payment of a finished bill is not", () => {
    const made = paymentsMade([
      one("Rent", [pay(1_000_000)]),
      one("Water", [pay(200_000)], { state: "finished", plannedMinor: 250_000 }),
    ]);
    expect(lines(made)).toEqual([
      ["Rent", 1_000_000, true],
      ["Water", 200_000, false],
    ]);
  });

  it("card bills, plan payments and paybacks to a person count; nothing paid gives none", () => {
    const made = paymentsMade([
      one("Visa bill", [pay(1)], { kind: "card_bill" }),
      one("Phone", [pay(2)], { kind: "plan_payment" }),
      one("Pay back Felix", [pay(3)], { kind: "person_payback" }),
      one("Gym", []),
    ]);
    expect(made.map((x) => x.payment.amountMinor)).toEqual([1, 2, 3]);
  });

  it("moves to savings are not payments to anyone", () => {
    const made = paymentsMade([
      one("Trip", [pay(500_000)], { kind: "savings" }),
      one("Pay back savings", [pay(500_000)], { kind: "savings_payback" }),
    ]);
    expect(made).toEqual([]);
  });

  it("only the asked day, newest day first without one", () => {
    const list = [one("Rent", [pay(100, YESTERDAY), pay(200)])];
    expect(paymentsMade(list, TODAY).map((x) => x.payment.amountMinor)).toEqual([200]);
    expect(paymentsMade(list).map((x) => x.payment.amountMinor)).toEqual([200, 100]);
  });

  it("summed as paid, each currency on its own, the spending currency first", () => {
    const made = paymentsMade([
      one("Hosting", [pay(1_500, TODAY, "USD", 450_000)]),
      one("Rent", [pay(1_000_000)]),
      one("Water", [pay(200_000)]),
    ]);
    expect(paidTotals(made, "LKR")).toEqual([
      { currency: "LKR", minor: 1_200_000 },
      { currency: "USD", minor: 1_500 },
    ]);
    expect(paidTotals([], "LKR")).toEqual([]);
  });

  it("listing them changes no number: paid from set-aside is not spent today", () => {
    const cycle = (payments: PaymentEntry[]): CycleEntries => ({
      spendingCurrency: "LKR",
      expectedSalaryOn: "2026-11-30",
      incomes: [{ kind: "opening", currency: "LKR", amountMinor: 9_000_000, toSavingsMinor: 0 }],
      spends: [],
      commitments: [one("Rent", payments)],
    });
    const before = cycle([]);
    const after = cycle([pay(1_000_000)]);
    paymentsMade(after.commitments ?? []);
    expect(todayView(after, TODAY)).toEqual(todayView(before, TODAY));
    expect(freeMoney(after)).toBe(freeMoney(before));
  });
});
