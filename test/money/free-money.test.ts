import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  afterFreeSend,
  type CycleEntries,
  checkFreeSend,
  commitmentAfterSend,
  commitmentRoomMinor,
  type FreeCommitment,
  fairShareMinor,
  freeIn,
  freeMoney,
  goalRoomMinor,
  goalStatus,
  NOT_ENTERED_NOTE,
  notCountedMinor,
  notEnteredIncomes,
  type PlaceTotal,
  potAfterSend,
  sendableMinor,
  sendableWithMinor,
  takeFromCounted,
  toCountMinor,
  todayView,
  withCounted,
} from "../../src/money";

// SAB-128 · Use free money. Each case names the rule it checks (spec 5, 8).

const C = "LKR";
const D = "USD";
const TODAY = "2026-11-10";
const SALARY = "2026-11-25";

const base = (more: Partial<CycleEntries> = {}): CycleEntries => ({
  spendingCurrency: C,
  startedOn: "2026-11-01",
  expectedSalaryOn: SALARY,
  incomes: [{ kind: "salary", currency: C, amountMinor: 10_000_000, toSavingsMinor: 0 }],
  spends: [],
  ...more,
});
const bill = (plannedMinor: number, more: Partial<FreeCommitment> = {}): FreeCommitment => ({
  currency: C,
  plannedMinor,
  dueOn: "2026-11-20",
  state: "open",
  kind: "bill",
  ...more,
});
const two = (rupees: number, dollars: number, more: Partial<CycleEntries> = {}) =>
  base({
    salaryCurrency: D,
    countingRate: "300",
    reserveRate: "300",
    incomes: [
      { kind: "salary", currency: C, amountMinor: rupees, toSavingsMinor: 0 },
      { kind: "salary", currency: D, amountMinor: dollars, toSavingsMinor: 0 },
    ],
    ...more,
  });

describe("what can be sent (sendableMinor)", () => {
  it("one currency: the free money after the set-asides, never below zero", () => {
    expect(sendableMinor(base({ commitments: [bill(4_000_000)] }), C)).toBe(6_000_000);
    expect(sendableMinor(base({ commitments: [bill(12_000_000)] }), C)).toBe(0);
    expect(sendableMinor(base(), D)).toBe(0);
  });

  it("two currencies: each its own money", () => {
    const e = two(5_000_000, 100_00);
    expect(sendableMinor(e, C)).toBe(5_000_000);
    expect(sendableMinor(e, D)).toBe(100_00);
  });

  it("dollars reserved for rupee set-asides are not free; without a rate none are", () => {
    // Rs 9,000 short: $30 reserved at 300.
    const e = two(0, 100_00, { commitments: [bill(900_000)] });
    expect(sendableMinor(e, D)).toBe(70_00);
    expect(sendableMinor(e, C)).toBe(0);
    expect(sendableMinor({ ...e, countingRate: null, reserveRate: null }, D)).toBe(0);
  });

  it("dollars below zero hold back the rupees that make up for them", () => {
    const e = two(5_000_000, 0, { commitments: [bill(100_00, { currency: D })] });
    // -$100 counts as -Rs 30,000: Rs 20,000 is free.
    expect(sendableMinor(e, C)).toBe(2_000_000);
  });
});

describe("free money sent to savings (a movement below zero in takenOut)", () => {
  it("lowers free money and today's allowance at once, by exactly its amount", () => {
    const e = base();
    const sent = { ...e, takenOut: [{ currency: C, amountMinor: -3_000_000, movedOn: TODAY }] };
    expect(freeMoney(sent)).toBe(7_000_000);
    expect(todayView(sent, TODAY).allowanceMinor).toBeLessThan(todayView(e, TODAY).allowanceMinor);
  });

  it("any send up to the limit leaves free money at zero or more", async () => {
    const amount = fc.integer({ min: 0, max: 50_000_000 });
    await fc.assert(
      fc.property(
        amount,
        fc.integer({ min: 0, max: 500_000 }),
        amount,
        fc.integer({ min: 0, max: 500_000 }),
        fc.constantFrom("300", "299.37", "0.7"),
        fc.constantFrom("300", "310.5", null),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.boolean(),
        (rs, usd, billRs, billUsd, countingRate, reserveRate, part, dollars) => {
          const e = two(rs, usd, {
            countingRate,
            reserveRate,
            commitments: [bill(billRs), bill(billUsd, { currency: D })],
          });
          const cur = dollars ? D : C;
          const max = sendableMinor(e, cur);
          const x = Math.floor(max * part);
          for (const amountMinor of [x, max]) {
            const after = { ...e, takenOut: [{ currency: cur, amountMinor: -amountMinor, movedOn: TODAY }] };
            expect(freeIn(after, cur)).toBe(freeIn(e, cur) - amountMinor);
            if (max > 0) expect(freeMoney(after)).toBeGreaterThanOrEqual(0);
            expect(sendableMinor(after, cur)).toBe(max - amountMinor);
          }
        },
      ),
    );
  });
});

describe("commitments and pots", () => {
  const drop = (e: CycleEntries, after: CycleEntries) => freeMoney(e) - freeMoney(after);

  it("this cycle's bill gets a higher amount; a part paid past it too", () => {
    for (const c of [
      bill(1_000_000),
      bill(1_000_000, { payments: [{ amountMinor: 400_000, currency: C, paidOn: TODAY }] }),
      bill(1_000_000, { payments: [{ amountMinor: 1_200_000, currency: C, paidOn: TODAY }] }),
    ]) {
      const after = { ...c, ...commitmentAfterSend(c, 250_000, SALARY) };
      expect(drop(base({ commitments: [c] }), base({ commitments: [after] }))).toBe(250_000);
      expect(commitmentRoomMinor(c, SALARY)).toBeNull();
    }
  });

  it("a coming-up one is kept for, up to what is still to pay on it", () => {
    const c = bill(1_000_000, { dueOn: "2026-12-05", keptMinor: 300_000 });
    expect(commitmentRoomMinor(c, SALARY)).toBe(700_000);
    const after = { ...c, ...commitmentAfterSend(c, 700_000, SALARY) };
    expect(after).toMatchObject({ plannedMinor: 1_000_000, keptMinor: 1_000_000 });
    expect(drop(base({ commitments: [c] }), base({ commitments: [after] }))).toBe(700_000);
    expect(commitmentRoomMinor(after, SALARY)).toBe(0);
  });

  it("not a card bill, a goal share, a finished one, or a fixed debt of this cycle", () => {
    for (const more of [
      { kind: "card_bill" },
      { goalId: "g" },
      { state: "finished" as const },
      { planId: "p" },
      { personDebtId: "p" },
      { prepaymentId: "p" },
    ]) {
      expect(commitmentRoomMinor(bill(1_000_000, more), SALARY)).toBe(0);
    }
    expect(commitmentRoomMinor(bill(500_000, { planId: "p", dueOn: "2026-12-05" }), SALARY)).toBe(500_000);
  });

  it("a pot has that much more left in it, used up or not", () => {
    const pot = { id: "p", currency: C, amountMinor: 500_000, archived: false };
    const spent = (amountMinor: number) => [{ spentOn: TODAY, currency: C, amountMinor, potId: "p" }];
    for (const n of [0, 200_000, 800_000]) {
      const spends = n ? spent(n) : [];
      const amountMinor = potAfterSend(pot, spends, 100_000);
      expect(drop(base({ pots: [pot], spends }), base({ pots: [{ ...pot, amountMinor }], spends }))).toBe(
        100_000,
      );
    }
  });
});

describe("goals", () => {
  const g = {
    id: "g",
    name: "Trip",
    currency: C,
    targetMinor: 12_000_000,
    byOn: "2027-03-01",
    startMinor: 0,
    stopped: false,
    movedMinor: 0,
    shareCount: 1,
  };
  const at = { startedOn: "2026-11-01", usualPayDay: 25, nextSalaryOn: SALARY, today: TODAY };
  const share = [{ plannedMinor: 2_400_000, coveredMinor: 0, open: true }];

  it("takes what is left to save less its open share; a stopped or reached one nothing", () => {
    expect(goalRoomMinor(g, 2_400_000)).toBe(9_600_000);
    expect(goalRoomMinor({ ...g, stopped: true }, 0)).toBe(0);
    expect(goalRoomMinor({ ...g, movedMinor: 12_000_000 }, 0)).toBe(0);
  });

  it("a share set below the fair share stays Behind until sends cover the gap, by exactly what is short", () => {
    // Rs 300,000 by 21 Jun over 7 cycles: fair share Rs 42,858. Only Rs 10,000 is set aside.
    const laptop = {
      ...g,
      targetMinor: 30_000_000,
      byOn: "2027-06-21",
      startMinor: 0,
      stopped: false,
      movedMinor: 0,
      shareCount: 1,
    };
    const now = [{ plannedMinor: 1_000_000, coveredMinor: 0, open: true }];
    const cycle = {
      startedOn: "2026-12-23",
      usualPayDay: 25,
      nextSalaryOn: "2026-12-25",
      today: "2026-12-23",
    };
    const after = (sentNowMinor: number) =>
      goalStatus({ ...laptop, movedMinor: sentNowMinor }, now, { ...cycle, sentNowMinor });
    expect(after(0)).toEqual({ kind: "behind", shortMinor: 3_285_800 });
    expect(after(2_000_000)).toEqual({ kind: "behind", shortMinor: 1_285_800 });
    expect(after(3_285_800)).toEqual({ kind: "on_plan", shareMinor: 4_285_800, cyclesLeft: 7 });
  });

  it("salary day: a part of the leftover and the share worked out after it are never Behind", () => {
    const cycle = { startedOn: "2026-12-25", usualPayDay: 25, nextSalaryOn: "2027-01-25" };
    for (const sentNowMinor of [0, 1, 1_000_000, 4_833_400, 20_000_000]) {
      const laptop = {
        ...g,
        targetMinor: 30_000_000,
        byOn: "2027-06-21",
        startMinor: 0,
        stopped: false,
        movedMinor: 1_000_000 + sentNowMinor,
        shareCount: 1,
      };
      const share = fairShareMinor(laptop, cycle);
      const status = goalStatus(
        { ...laptop, shareCount: 2 },
        [{ plannedMinor: share, coveredMinor: 0, open: true }],
        { ...cycle, today: "2026-12-25", sentNowMinor },
      );
      expect(status).toEqual({ kind: "on_plan", shareMinor: 4_833_400, cyclesLeft: 6 });
    }
  });

  it("a send on top of the share never makes it Behind, and a smaller share plus a send is on plan", () => {
    const before = goalStatus(g, share, at);
    const sent = { ...g, movedMinor: 1_000_000 };
    expect(before.kind).toBe("on_plan");
    expect(goalStatus(sent, share, { ...at, sentNowMinor: 1_000_000 })).toEqual(before);
    const less = [{ plannedMinor: 1_400_000, coveredMinor: 0, open: true }];
    expect(goalStatus(g, less, at).kind).toBe("behind");
    expect(goalStatus(sent, less, { ...at, sentNowMinor: 1_000_000 }).kind).toBe("on_plan");
  });
});

describe("the preview before sending (afterFreeSend)", () => {
  const e = {
    ...base(),
    expectedSalaryOn: SALARY,
    commitments: [
      { ...bill(3_000_000), id: "now" },
      { ...bill(3_000_000, { dueOn: "2026-12-05" }), id: "later" },
    ],
    pots: [{ id: "food", currency: C, amountMinor: 1_000_000, archived: false }],
    spends: [{ spentOn: TODAY, currency: C, amountMinor: 1_500_000, potId: "food" }],
  };
  it.each([
    ["savings", null],
    ["goal", "g"],
    ["commitment", "now"],
    ["commitment", "later"],
    ["pot", "food"],
  ] as const)("free money goes down by exactly what is sent: %s %s", (to, targetId) => {
    const after = afterFreeSend(e, { to, targetId, currency: C, amountMinor: 700_000 }, TODAY);
    expect(freeMoney(after)).toBe(freeMoney(e) - 700_000);
    expect(todayView(after, TODAY).allowanceMinor).toBeLessThan(todayView(e, TODAY).allowanceMinor);
  });
});

describe("checkFreeSend", () => {
  const ctx = {
    spendingCurrency: C,
    salaryCurrency: C,
    sendableMinor: 1_000,
    roomMinor: 500 as number | null,
  };
  it("above zero, a user's currency, at most what is free and what the thing can take", () => {
    expect(checkFreeSend({ currency: C, amountMinor: 500 }, ctx)).toEqual([]);
    expect(checkFreeSend({ currency: C, amountMinor: 501 }, ctx)).toEqual(["room"]);
    expect(checkFreeSend({ currency: C, amountMinor: 1_001 }, { ...ctx, roomMinor: null })).toEqual([
      "too_much",
    ]);
    for (const amountMinor of [0, -1, 1.5]) {
      expect(checkFreeSend({ currency: C, amountMinor }, ctx)).toEqual(["amount"]);
    }
    expect(checkFreeSend({ currency: "EUR", amountMinor: 1 }, ctx)).toEqual(["currency"]);
  });
});

describe("money the places hold past what the app counts (SAB-129)", () => {
  const total = (currency: string, differenceMinor: number | null) =>
    ({ currency, differenceMinor }) as PlaceTotal;

  it("is known only when every place has a balance and none holds less than counted", () => {
    expect(notCountedMinor([total(C, 50_000)], C)).toBe(50_000);
    expect(notCountedMinor([total(C, 50_000), total(D, 0)], C)).toBe(50_000);
    expect(notCountedMinor([total(C, 0), total(D, 20_00)], D)).toBe(20_00);
    expect(notCountedMinor([total(C, null), total(D, 20_00)], D)).toBe(0);
    // Dollars missing next to rupees too many: a change of dollars not entered, not new money.
    expect(notCountedMinor([total(C, 3_000_000), total(D, -100_00)], C)).toBe(0);
    expect(notCountedMinor([total(C, -5)], C)).toBe(0);
    expect(notCountedMinor([], C)).toBe(0);
  });

  it("only what free money lacks is counted; the set-asides short come first", () => {
    const e = base({ commitments: [bill(9_000_000)] }); // Rs 10,000 free
    expect(sendableWithMinor(e, C, 500_000)).toBe(1_500_000);
    expect(toCountMinor(e, C, 800_000)).toBe(0);
    expect(toCountMinor(e, C, 1_200_000)).toBe(200_000);
    const short = base({ commitments: [bill(10_300_000)] }); // Rs 3,000 short
    expect(sendableWithMinor(short, C, 500_000)).toBe(200_000);
    expect(sendableWithMinor(short, C, 200_000)).toBe(0);
    expect(toCountMinor(short, C, 200_000)).toBe(500_000);
    // Dollars: the rupees short need $100 of them first.
    const dollars = two(0, 50_00, { commitments: [bill(3_000_000)] });
    expect(sendableWithMinor(dollars, D, 80_00)).toBe(30_00);
    expect(toCountMinor(dollars, D, 30_00)).toBe(80_00);
  });

  it("counted, exactly the amount can be sent and free money ends where it was", () => {
    const e = base({ commitments: [bill(9_000_000)] });
    const after = withCounted(e, C, toCountMinor(e, C, 1_200_000), TODAY);
    expect(sendableMinor(after, C)).toBe(1_200_000);
    expect(withCounted(e, C, 0, TODAY)).toBe(e);
  });

  it("finds this cycle's counted money, to ask whether an income entered later is it", () => {
    const counted = { kind: "extra", currency: C, toSavingsMinor: 0, note: NOT_ENTERED_NOTE, placeId: null };
    const all = [counted, { ...counted, note: "Refund" }, { ...counted, currency: D }];
    expect(notEnteredIncomes(all, C)).toEqual([counted]);
  });

  it("an income that is money counted already takes that much out of it", () => {
    const [a, b] = [{ amountMinor: 1000 }, { amountMinor: 500 }];
    const left = (n: number) => takeFromCounted([a, b], n).map((x) => x.leftMinor);
    expect(left(400)).toEqual([600]);
    expect(left(1000)).toEqual([0]);
    expect(left(1200)).toEqual([0, 300]);
    expect(left(9000)).toEqual([0, 0]);
    expect(left(0)).toEqual([]);
  });
});
