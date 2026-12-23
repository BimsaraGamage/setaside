import fc from "fast-check";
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
  movableNowMinor,
  potAfterSend,
  sendableMinor,
  shortMinor,
  todayView,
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

  it("any send up to the limit leaves free money at zero or more", () => {
    const amount = fc.integer({ min: 0, max: 50_000_000 });
    fc.assert(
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

describe("not enough on the Move page (movableNowMinor)", () => {
  it("what is still to move, less what the set-asides are short", () => {
    const c = bill(5_000_000);
    // Rs 100,000 in, Rs 130,000 set aside: Rs 30,000 short.
    const e = base({ commitments: [c, bill(8_000_000)] });
    expect(shortMinor(e, C)).toBe(3_000_000);
    expect(movableNowMinor(e, c)).toBe(2_000_000);
    expect(movableNowMinor(base({ commitments: [c] }), c)).toBe(5_000_000);
    expect(movableNowMinor(base({ commitments: [c, bill(20_000_000)] }), c)).toBe(0);
  });

  it("a coming-up one has only what is kept for it and what is free", () => {
    const c = bill(5_000_000, { dueOn: "2026-12-05", keptMinor: 1_000_000 });
    // Rs 100,000 in, Rs 70,000 set aside, Rs 10,000 kept: Rs 20,000 free.
    expect(movableNowMinor(base({ commitments: [c, bill(7_000_000)] }), c)).toBe(3_000_000);
    expect(movableNowMinor(base({ commitments: [c] }), c)).toBe(5_000_000);
    // Rs 5,000 short: only half of what is kept is really there.
    expect(movableNowMinor(base({ commitments: [c, bill(9_500_000)] }), c)).toBe(500_000);
  });

  it("rupees short count as covered by free dollars; dollars short stand alone", () => {
    const e = two(0, 100_00, { commitments: [bill(900_000)] });
    expect(shortMinor(e, C)).toBe(0);
    // Rs 36,000 set aside, $100 covers Rs 30,000 of it.
    expect(shortMinor(two(0, 100_00, { commitments: [bill(3_600_000)] }), C)).toBe(600_000);
    expect(shortMinor(two(5_000_000, 0, { commitments: [bill(10_00, { currency: D })] }), D)).toBe(10_00);
  });

  it("a dollar share leaves the dollars the rupee set-asides need", () => {
    const share = bill(250_00, { currency: D, kind: "savings" });
    // $300 in, $250 share; Rs 60,000 of bills with no rupees need $200: $100 can move.
    const e = two(0, 300_00, { commitments: [share, bill(6_000_000)] });
    expect(freeMoney(e)).toBeLessThan(0);
    expect(movableNowMinor(e, share)).toBe(100_00);
    // Rupees that cover part of the bills leave more: Rs 30,000 short needs $100.
    expect(movableNowMinor(two(3_000_000, 300_00, { commitments: [share, bill(6_000_000)] }), share)).toBe(
      200_00,
    );
    // Dollars short too ($200 in), or the bills need every dollar.
    expect(movableNowMinor(two(0, 200_00, { commitments: [share, bill(3_000_000)] }), share)).toBe(100_00);
    expect(movableNowMinor(two(0, 200_00, { commitments: [share, bill(9_000_000)] }), share)).toBe(0);
    // Enough for all of it.
    expect(movableNowMinor(two(0, 450_00, { commitments: [share, bill(6_000_000)] }), share)).toBe(250_00);
    // No rate to cover rupees at: none is known to be spare.
    const noRate = { ...e, countingRate: null, reserveRate: null };
    expect(movableNowMinor(noRate, share)).toBe(0);
  });

  it("moving what it says and keeping the rest for later leaves every other set-aside covered", () => {
    const n = (max: number) => fc.integer({ min: 0, max });
    fc.assert(
      fc.property(
        n(9_000_000),
        n(500_00),
        n(9_000_000),
        n(200_00),
        n(400_00),
        (rs, usd, rsBill, usdBill, want) => {
          const others = [bill(rsBill), bill(usdBill, { currency: D })];
          const share = bill(want, { currency: D, kind: "savings" });
          const can = movableNowMinor(two(rs, usd, { commitments: [...others, share] }), share);
          // Covered: no dollars past the dollars held, and rupees short covered by the rest. Rupees never cover dollars.
          const covered = (minor: number) => {
            const e = two(rs, usd, { commitments: [...others, bill(minor, { currency: D })] });
            return freeIn(e, D) >= 0 && freeMoney(e) >= 0;
          };
          if (can > 0) expect(covered(can)).toBe(true);
          if (can < want) expect(covered(can + 1)).toBe(false);
        },
      ),
    );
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
