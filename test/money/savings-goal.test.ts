import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  checkFromGoal,
  checkGoalSpend,
  checkGoalsKept,
  checkGoalTakeOut,
  checkSavingsGoal,
  type FromGoal,
  fairShareMinor,
  goalDrafts,
  goalLeftMinor,
  goalLive,
  goalLowerMinor,
  goalRestMinor,
  goalRoomMinor,
  goalSavedMinor,
  goalSharesLeft,
  goalStartMaxMinor,
  goalStatus,
  goalsCanGive,
  goalsOverMinor,
  goalUnspentMinor,
  lowerFor,
  mostInOneGoMinor,
  nextGoalShareMinor,
  type SavingsGoalEntry,
  savingsInNoGoalMinor,
} from "../../src/money";

// SAB-68 · Savings goals (spec 5, decided in SAB-67). Each case names the rule it checks.

const japan: SavingsGoalEntry = {
  id: "g1",
  name: "Trip to Japan",
  currency: "LKR",
  targetMinor: 60_000_000,
  byOn: "2027-06-01",
  startMinor: 0,
  stopped: false,
  movedMinor: 0,
  takenOutMinor: 0,
  shareCount: 0,
};

const ctx = { spendingCurrency: "LKR", salaryCurrency: "USD", savingsMinor: 10_000_000 };

describe("checking a savings goal (spec 5)", () => {
  it("Trip to Japan, Rs 600,000 by 1 Jun 2027, is fine", () => {
    expect(
      checkSavingsGoal(
        {
          name: "Trip to Japan",
          currency: "LKR",
          targetMinor: 60_000_000,
          byOn: "2027-06-01",
          startMinor: 0,
        },
        { ...ctx, today: "2026-11-22" },
      ),
    ).toEqual([]);
  });

  it("needs a name, a whole target above zero, a by date after today and one of the user's currencies", () => {
    expect(
      checkSavingsGoal(
        { name: " ", currency: "EUR", targetMinor: 0, byOn: "2026-11-22", startMinor: 0 },
        { ...ctx, today: "2026-11-22" },
      ),
    ).toEqual(["name", "currency", "target", "by_on"]);
  });

  it("already saved is at most the savings total and the target", () => {
    const base = { name: "Car", currency: "LKR", targetMinor: 5_000_000, byOn: "2027-01-01" };
    expect(checkSavingsGoal({ ...base, startMinor: 10_000_001 }, { ...ctx, today: "2026-11-22" })).toEqual([
      "start",
    ]);
    expect(checkSavingsGoal({ ...base, startMinor: -1 }, { ...ctx, today: "2026-11-22" })).toEqual(["start"]);
    expect(checkSavingsGoal({ ...base, startMinor: 5_000_000 }, { ...ctx, today: "2026-11-22" })).toEqual([]);
  });

  it("a changed goal may keep a by date that has passed", () => {
    expect(
      checkSavingsGoal(
        { name: "Car", currency: "LKR", targetMinor: 5_000_000, byOn: "2026-10-01", startMinor: 0 },
        { ...ctx, today: "2026-11-22", keepByOn: "2026-10-01" },
      ),
    ).toEqual([]);
  });
});

describe("saved toward a goal (spec 5)", () => {
  it("is already saved plus what its shares' moves cover", () => {
    expect(goalSavedMinor({ ...japan, startMinor: 1_000_000, movedMinor: 2_500_000 })).toBe(3_500_000);
  });

  // SAB-69 · Take out of savings from a goal (SAB-67 pick 9).
  it("less what take-outs from it took", () => {
    expect(
      goalSavedMinor({ ...japan, startMinor: 1_000_000, movedMinor: 2_500_000, takenOutMinor: 500_000 }),
    ).toBe(3_000_000);
  });
});

describe("taking out from a goal (SAB-67 pick 9)", () => {
  const saved = { ...japan, movedMinor: 2_500_000 };

  it("up to what is saved toward it, in its currency, is fine", () => {
    expect(checkGoalTakeOut({ currency: "LKR", amountMinor: 2_500_000 }, saved)).toEqual([]);
  });

  it("more than is saved toward it is too much", () => {
    expect(checkGoalTakeOut({ currency: "LKR", amountMinor: 2_500_001 }, saved)).toEqual(["goal_too_much"]);
    expect(
      checkGoalTakeOut({ currency: "LKR", amountMinor: 2_000_001 }, { ...saved, takenOutMinor: 500_000 }),
    ).toEqual(["goal_too_much"]);
  });

  it("a goal in the other currency can't be named", () => {
    expect(checkGoalTakeOut({ currency: "USD", amountMinor: 100 }, saved)).toEqual(["goal"]);
  });

  it("a take-out makes what is left bigger, so the next fair share grows", () => {
    const at = { startedOn: "2026-12-25", usualPayDay: 25 };
    const before = fairShareMinor(saved, at);
    const after = fairShareMinor({ ...saved, takenOutMinor: 1_000_000 }, at);
    expect(after).toBeGreaterThan(before);
  });

  it("a take-out from a reached goal makes it no longer reached", () => {
    const cycle = { startedOn: "2026-11-25", usualPayDay: 25, today: "2026-11-30" };
    const full = { ...japan, movedMinor: 60_000_000, shareCount: 7 };
    expect(goalStatus(full, [], cycle)).toEqual({ kind: "reached" });
    expect(goalStatus({ ...full, takenOutMinor: 1 }, [], cycle).kind).not.toBe("reached");
  });
});

// SAB-79 · Spend from a savings goal (spec 5, decided in SAB-75).
describe("spending from a goal (SAB-75)", () => {
  const saved = { ...japan, movedMinor: 60_000_000, shareCount: 7 };
  const spend = (amountMinor: number, note = "Flights") => ({ currency: "LKR", amountMinor, note });

  it("still counts as saved toward it: progress, Reached and the fair share leave it out (pick 3)", () => {
    const spent = { ...saved, spentMinor: 25_000_000 };
    expect(goalSavedMinor(spent)).toBe(60_000_000);
    const cycle = { startedOn: "2026-11-25", usualPayDay: 25, today: "2026-11-30" };
    expect(goalStatus(spent, [], cycle)).toEqual({ kind: "reached" });
    const half = { ...japan, movedMinor: 20_000_000, shareCount: 2 };
    const at = { startedOn: "2026-12-25", usualPayDay: 25 };
    const halfSpent: SavingsGoalEntry = { ...half, spentMinor: 10_000_000 };
    expect(fairShareMinor(halfSpent, at)).toBe(fairShareMinor(half, at));
  });

  it("left is saved toward it less take-outs and spends, never below zero", () => {
    expect(goalUnspentMinor({ ...saved, takenOutMinor: 2_000_000, spentMinor: 25_000_000 })).toBe(33_000_000);
    expect(goalUnspentMinor({ ...saved, spentMinor: 70_000_000 })).toBe(0);
  });

  it("up to what is left, with a note, is fine (pick 4, 6)", () => {
    expect(checkGoalSpend(spend(60_000_000), saved, 60_000_000)).toEqual([]);
    expect(checkGoalSpend(spend(1), { ...saved, spentMinor: 59_999_999 }, 60_000_000)).toEqual([]);
  });

  it("more than is left in the goal is too much", () => {
    expect(checkGoalSpend(spend(2), { ...saved, spentMinor: 59_999_999 }, 60_000_000)).toEqual([
      "goal_too_much",
    ]);
    expect(checkGoalSpend(spend(59_000_001), { ...saved, takenOutMinor: 1_000_000 }, 60_000_000)).toEqual([
      "goal_too_much",
    ]);
  });

  it("more than the savings total in its currency is too much", () => {
    expect(checkGoalSpend(spend(50_000_000), saved, 40_000_000)).toEqual(["too_much"]);
  });

  it("needs a note, an amount above zero and the goal's currency", () => {
    expect(checkGoalSpend(spend(100, "  "), saved, 60_000_000)).toEqual(["note"]);
    expect(checkGoalSpend(spend(100, "x".repeat(81)), saved, 60_000_000)).toEqual(["note"]);
    expect(checkGoalSpend(spend(0), saved, 60_000_000)).toEqual(["amount"]);
    expect(checkGoalSpend(spend(1.5), saved, 60_000_000)).toEqual(["amount"]);
    expect(checkGoalSpend({ ...spend(100), currency: "USD" }, saved, 60_000_000)).toEqual(["goal"]);
  });

  it("a take-out from a goal is at most what is left after its spends", () => {
    expect(
      checkGoalTakeOut({ currency: "LKR", amountMinor: 35_000_001 }, { ...saved, spentMinor: 25_000_000 }),
    ).toEqual(["goal_too_much"]);
    expect(
      checkGoalTakeOut({ currency: "LKR", amountMinor: 35_000_000 }, { ...saved, spentMinor: 25_000_000 }),
    ).toEqual([]);
  });

  it("left never goes below zero, whatever is spent within the checks", async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 30_000_000 }), { maxLength: 8 }), (amounts) => {
        let spentMinor = 0;
        for (const a of amounts) {
          const g = { ...saved, spentMinor };
          if (checkGoalSpend(spend(a), g, 1e12).length === 0) spentMinor += a;
        }
        expect(goalSavedMinor(saved) - spentMinor).toBeGreaterThanOrEqual(0);
      }),
    );
  });
});

describe("shares left (spec 5)", () => {
  it("counts this cycle and each usual pay day after its start and before the by date", () => {
    // Cycle from 25 Nov 2026, pay day 25: Dec … May are before 1 Jun 2027: 1 + 6.
    expect(goalSharesLeft({ byOn: "2027-06-01", startedOn: "2026-11-25", usualPayDay: 25 })).toBe(7);
  });

  it("a salary day landing on the by date is too late to count", () => {
    expect(goalSharesLeft({ byOn: "2027-01-25", startedOn: "2026-11-25", usualPayDay: 25 })).toBe(2);
  });

  it("is at least 1, also once the by date has passed", () => {
    expect(goalSharesLeft({ byOn: "2026-11-01", startedOn: "2026-11-25", usualPayDay: 25 })).toBe(1);
  });

  it("an early salary never counts the pay day it covered (SAB-87)", () => {
    // Salary on 23 Nov, the cycle's next salary day 25 Dec: 25 Nov is not another share.
    const early = {
      byOn: "2027-06-01",
      startedOn: "2026-11-23",
      usualPayDay: 25,
      nextSalaryOn: "2026-12-25",
    };
    expect(goalSharesLeft(early)).toBe(7);
  });

  it("counts from a next salary day the user moved off the usual pay day", () => {
    const moved = {
      byOn: "2027-06-01",
      startedOn: "2026-11-25",
      usualPayDay: 25,
      nextSalaryOn: "2026-12-28",
    };
    // 28 Dec, then 25 Jan … 25 May: 1 + 6.
    expect(goalSharesLeft(moved)).toBe(7);
    expect(goalSharesLeft({ ...moved, byOn: "2026-12-28" })).toBe(1);
  });
});

describe("the fair share (spec 5)", () => {
  const at = { startedOn: "2026-11-25", usualPayDay: 25 };

  it("is what is left over the shares left, rounded up to a whole unit", () => {
    // Rs 600,000 over 7 shares: 85,714.28… → Rs 85,715.
    expect(fairShareMinor(japan, at)).toBe(8_571_500);
  });

  it("the last share is only what is left", () => {
    const last = { ...japan, byOn: "2026-12-20", movedMinor: 59_999_950 };
    expect(fairShareMinor(last, at)).toBe(50);
  });

  it("counts already saved, moves and what is still to pay on shares already in the cycle", () => {
    const g = { ...japan, startMinor: 10_000_000, movedMinor: 15_000_000 };
    // Left 350,000 − 70,000 carried = 280,000 over 7 = 40,000.
    expect(fairShareMinor(g, { ...at, plannedMinor: 7_000_000 })).toBe(4_000_000);
  });

  it("is 0 once reached", () => {
    expect(fairShareMinor({ ...japan, movedMinor: 60_000_000 }, at)).toBe(0);
    expect(fairShareMinor({ ...japan, movedMinor: 70_000_000 }, at)).toBe(0);
  });

  it("dollars round up to a whole dollar", () => {
    const usd = { ...japan, currency: "USD", targetMinor: 100_000 };
    // $1,000 over 7 = 142.857… → $143.
    expect(fairShareMinor(usd, at)).toBe(14_300);
  });

  it("shares at the fair share each cycle always reach the target, never by more than the rounding", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000_000 }),
        fc.integer({ min: 1, max: 36 }),
        fc.integer({ min: 1, max: 31 }),
        (targetMinor, months, payDay) => {
          let g: SavingsGoalEntry = { ...japan, targetMinor, byOn: "2029-12-31" };
          let startedOn = "2026-11-25";
          // Run cycles up to the by date: each salary day moves the fair share.
          const byOn = addDaysMonths(startedOn, months);
          g = { ...g, byOn };
          for (let i = 0; i < 60 && goalSavedMinor(g) < g.targetMinor; i++) {
            const share = fairShareMinor(g, { startedOn, usualPayDay: payDay });
            expect(share).toBeGreaterThan(0);
            expect(share).toBeLessThanOrEqual(g.targetMinor - goalSavedMinor(g));
            g = { ...g, movedMinor: g.movedMinor + share };
            startedOn = nextPayDay(startedOn, payDay);
          }
          expect(goalSavedMinor(g)).toBe(g.targetMinor);
        },
      ),
    );
  });
});

describe("salary day's goal shares (spec 6 step 4)", () => {
  it("one Savings row per live goal, due on the new cycle's first day, never Every cycle", () => {
    expect(goalDrafts([japan], { startedOn: "2026-11-25", usualPayDay: 25 })).toEqual([
      {
        goalId: "g1",
        recurringId: null,
        carriedFromId: null,
        name: "Trip to Japan",
        kind: "savings",
        currency: "LKR",
        plannedMinor: 8_571_500,
        dueOn: "2026-11-25",
        everyCycle: false,
      },
    ]);
  });

  it("leaves out stopped and reached goals", () => {
    const stopped = { ...japan, id: "g2", stopped: true };
    const reached = { ...japan, id: "g3", movedMinor: 60_000_000 };
    expect(goalDrafts([stopped, reached], { startedOn: "2026-11-25", usualPayDay: 25 })).toEqual([]);
  });

  it("what step 2 paid or carried counts first", () => {
    const [row] = goalDrafts(
      [japan],
      { startedOn: "2026-11-25", usualPayDay: 25 },
      { planned: { g1: 7_000_000 }, paid: { g1: 2_000_000 } },
    );
    // Left 600,000 − 20,000 paid − 70,000 carried = 510,000 over 7 → 72,857.14… → 72,858.
    expect(row?.plannedMinor).toBe(7_285_800);
  });

  it("an early salary spreads over the same shares as an on-time one (SAB-87)", () => {
    const [onTime] = goalDrafts([japan], { startedOn: "2026-11-25", usualPayDay: 25 });
    const [early] = goalDrafts([japan], {
      startedOn: "2026-11-23",
      usualPayDay: 25,
      nextSalaryOn: "2026-12-25",
    });
    expect(early?.plannedMinor).toBe(onTime?.plannedMinor);
    expect(early?.dueOn).toBe("2026-11-23");
  });

  it("by date passed, not reached: all that is left as one share", () => {
    const late = { ...japan, byOn: "2026-11-01", movedMinor: 50_000_000 };
    const [row] = goalDrafts([late], { startedOn: "2026-11-25", usualPayDay: 25 });
    expect(row?.plannedMinor).toBe(10_000_000);
  });
});

describe("a goal's status line (spec 10)", () => {
  const cycle = { startedOn: "2026-11-25", usualPayDay: 25, today: "2026-11-30" };

  it("a share at the fair share: Rs X a cycle · N cycles left", () => {
    const g = { ...japan, shareCount: 1 };
    expect(goalStatus(g, [{ plannedMinor: 8_571_500, coveredMinor: 0, open: true }], cycle)).toEqual({
      kind: "on_plan",
      shareMinor: 8_571_500,
      cyclesLeft: 7,
    });
  });

  it("a share lowered or removed this cycle: Behind by what is short", () => {
    const g = { ...japan, shareCount: 1 };
    expect(goalStatus(g, [{ plannedMinor: 7_571_500, coveredMinor: 0, open: true }], cycle)).toEqual({
      kind: "behind",
      shortMinor: 1_000_000,
    });
    expect(goalStatus({ ...g, shareCount: 2 }, [], cycle)).toEqual({ kind: "behind", shortMinor: 8_571_500 });
  });

  it("this cycle's moves count toward the share, not twice", () => {
    const g = { ...japan, shareCount: 1, movedMinor: 8_571_500 };
    expect(goalStatus(g, [{ plannedMinor: 8_571_500, coveredMinor: 8_571_500, open: false }], cycle)).toEqual(
      { kind: "on_plan", shareMinor: 8_571_500, cyclesLeft: 7 },
    );
  });

  it("a take-out this cycle doesn't make this cycle's share Behind: the next salary day's share grows", () => {
    const g = { ...japan, shareCount: 1, takenOutMinor: 5_000_000, startMinor: 5_000_000 };
    expect(
      goalStatus(g, [{ plannedMinor: 7_857_200, coveredMinor: 0, open: true }], {
        ...cycle,
        takenOutNowMinor: 5_000_000,
      }),
    ).toEqual({ kind: "on_plan", shareMinor: 7_857_200, cyclesLeft: 7 });
  });

  it("a goal with no share yet starts next salary day", () => {
    expect(goalStatus(japan, [], cycle)).toEqual({ kind: "starts", shareMinor: 10_000_000 });
  });

  it("Reached once saved toward it is at the target", () => {
    expect(goalStatus({ ...japan, movedMinor: 60_000_000 }, [], cycle)).toEqual({ kind: "reached" });
  });

  it("By date passed with what is left", () => {
    const g = { ...japan, byOn: "2026-11-29", movedMinor: 50_000_000, shareCount: 3 };
    expect(goalStatus(g, [], cycle)).toEqual({ kind: "passed", leftMinor: 10_000_000 });
  });

  it("Stopped", () => {
    expect(goalStatus({ ...japan, stopped: true }, [], cycle)).toEqual({ kind: "stopped" });
  });
});

/** `months` months after a day, on its day of the month (clamped). */
function addDaysMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last)))
    .toISOString()
    .slice(0, 10);
}

function nextPayDay(day: string, payDay: number): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  for (let off = 0; off < 3; off++) {
    const t = new Date(Date.UTC(y, m - 1 + off, 1));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    const c = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(payDay, last)))
      .toISOString()
      .slice(0, 10);
    if (c > day) return c;
  }
  throw new Error("unreachable");
}

// SAB-133 · Goals never show more than savings hold (spec 5).
describe("savings in no goal, and goals that show too much (SAB-133)", () => {
  const laptop = { ...japan, id: "laptop", targetMinor: 20_000_000, startMinor: 7_000_000 };
  const trip = { ...japan, id: "trip", startMinor: 3_000_000 };

  it("in no goal = the savings total less what every goal holds", () => {
    expect(savingsInNoGoalMinor([laptop], "LKR", 10_000_000)).toBe(3_000_000);
    expect(savingsInNoGoalMinor([laptop, trip], "LKR", 10_000_000)).toBe(0);
    expect(goalsOverMinor([laptop, trip], "LKR", 10_000_000)).toBe(0);
  });

  it("a stopped goal still holds its money; money spent from a goal is not held", () => {
    const stopped: SavingsGoalEntry = { ...laptop, stopped: true };
    expect(savingsInNoGoalMinor([stopped], "LKR", 10_000_000)).toBe(3_000_000);
    expect(savingsInNoGoalMinor([{ ...laptop, spentMinor: 2_000_000 }], "LKR", 8_000_000)).toBe(3_000_000);
  });

  it("each currency on its own", () => {
    expect(savingsInNoGoalMinor([laptop], "USD", 50_000)).toBe(50_000);
    expect(goalsOverMinor([laptop], "USD", 0)).toBe(0);
  });

  it("savings Rs 50,000 with a goal at Rs 70,000: Rs 20,000 is not there", () => {
    expect(savingsInNoGoalMinor([laptop], "LKR", 5_000_000)).toBe(-2_000_000);
    const over = goalsOverMinor([laptop], "LKR", 5_000_000);
    expect(over).toBe(2_000_000);
    expect(goalLowerMinor(laptop, over)).toBe(2_000_000);
    const fixed = { ...laptop, loweredMinor: 2_000_000 };
    expect(goalSavedMinor(fixed)).toBe(5_000_000);
    expect(goalsOverMinor([fixed], "LKR", 5_000_000)).toBe(0);
  });

  it("a goal is lowered by at most what is left in it; savings below zero count as none", () => {
    expect(goalLowerMinor(trip, 8_000_000)).toBe(3_000_000);
    expect(goalLowerMinor({ ...trip, spentMinor: 2_500_000 }, 8_000_000)).toBe(500_000);
    expect(goalsOverMinor([trip], "LKR", -1_000_000)).toBe(3_000_000);
  });

  it("the next share grows by it, this cycle does not turn Behind, and it has room again", () => {
    const at = { startedOn: "2026-11-25", usualPayDay: 25, today: "2026-11-26" };
    const now = [{ plannedMinor: 7_571_500, coveredMinor: 7_571_500, open: false }];
    const g = { ...japan, startMinor: 7_000_000, movedMinor: 7_571_500, shareCount: 1 };
    const low = { ...g, loweredMinor: 2_000_000 };
    const before = goalStatus(g, now, at);
    expect(before.kind).toBe("on_plan");
    expect(goalStatus(low, now, { ...at, loweredNowMinor: 2_000_000 })).toEqual(before);
    const next = { startedOn: "2026-12-25", usualPayDay: 25 };
    // Rs 454,285 over 6 shares → 75,715; Rs 474,285 over 6 → 79,048.
    expect(nextGoalShareMinor(g, next)).toBe(7_571_500);
    expect(nextGoalShareMinor(low, next)).toBe(7_904_800);
    // An open share this cycle counts as moved by then; a stopped goal has no next share.
    expect(nextGoalShareMinor(g, { ...next, stillMinor: 45_428_500 })).toBe(0);
    expect(nextGoalShareMinor({ ...g, stopped: true }, next)).toBe(0);
    expect(goalRoomMinor(low, 0)).toBe(goalRoomMinor(g, 0) + 2_000_000);
  });

  const goal = fc
    .record({
      start: fc.nat(1_000_000),
      moved: fc.nat(1_000_000),
      out: fc.nat(100),
      spent: fc.nat(100),
      target: fc.integer({ min: 1, max: 3_000_000 }),
      currency: fc.constantFrom("LKR", "USD"),
      stopped: fc.boolean(),
    })
    .map((x): SavingsGoalEntry => {
      const all = x.start + x.moved;
      const takenOutMinor = Math.floor((all * x.out) / 100);
      return {
        ...japan,
        currency: x.currency,
        targetMinor: x.target,
        startMinor: x.start,
        movedMinor: x.moved,
        takenOutMinor,
        spentMinor: Math.floor(((all - takenOutMinor) * x.spent) / 100),
        stopped: x.stopped,
        shareCount: 1,
      };
    });

  it("goals within savings are never called wrong, and keep the numbers they had before", async () => {
    // The rules as they were before SAB-133.
    const savedBefore = (g: SavingsGoalEntry) => g.startMinor + g.movedMinor - (g.takenOutMinor ?? 0);
    const leftBefore = (g: SavingsGoalEntry) => Math.max(0, savedBefore(g) - (g.spentMinor ?? 0));
    const at = { startedOn: "2026-11-25", usualPayDay: 25 };
    await fc.assert(
      fc.property(fc.array(goal, { maxLength: 6 }), fc.nat(1_000_000), (goals, spare) => {
        for (const currency of ["LKR", "USD"]) {
          const held = goals.reduce((n, g) => (g.currency === currency ? n + leftBefore(g) : n), 0);
          expect(goalsOverMinor(goals, currency, held + spare)).toBe(0);
          expect(savingsInNoGoalMinor(goals, currency, held + spare)).toBe(spare);
        }
        for (const g of goals) {
          expect(goalLowerMinor(g, 0)).toBe(0);
          expect(goalSavedMinor(g)).toBe(savedBefore(g));
          expect(goalUnspentMinor(g)).toBe(leftBefore(g));
          expect(goalLeftMinor(g)).toBe(Math.max(0, g.targetMinor - savedBefore(g)));
          expect(goalLive(g)).toBe(!g.stopped && g.targetMinor > savedBefore(g));
          const none = { ...g, loweredMinor: 0 };
          expect(fairShareMinor(none, at)).toBe(fairShareMinor(g, at));
          expect(goalStatus(none, [], { ...at, today: "2026-11-26", loweredNowMinor: 0 })).toEqual(
            goalStatus(g, [], { ...at, today: "2026-11-26" }),
          );
        }
      }),
    );
  });

  it("tapping the fix on goals one by one, in any order, always ends with goals = savings", async () => {
    await fc.assert(
      fc.property(fc.array(goal, { minLength: 1, maxLength: 6 }), fc.nat(3_000_000), (goals, total) => {
        const list = goals.map((g) => ({ ...g, currency: "LKR" }));
        const over = goalsOverMinor(list, "LKR", total);
        for (const [i, g] of list.entries()) {
          const by = goalLowerMinor(g, goalsOverMinor(list, "LKR", total));
          expect(by).toBeLessThanOrEqual(goalUnspentMinor(g));
          list[i] = { ...g, loweredMinor: by } as (typeof list)[number];
        }
        expect(goalsOverMinor(list, "LKR", total)).toBe(0);
        if (over > 0) expect(savingsInNoGoalMinor(list, "LKR", total)).toBe(0);
      }),
    );
  });
});

// SAB-134 · Taking savings asks which goal it comes from (decided in SAB-130).
describe("Money out of savings and the goals (SAB-134)", () => {
  // Savings Rs 100,000: Laptop Rs 70,000, Car Rs 10,000, so Rs 20,000 in no goal.
  const goal = (id: string, startMinor: number, more: Partial<SavingsGoalEntry> = {}): SavingsGoalEntry => ({
    ...japan,
    id,
    name: id,
    startMinor,
    movedMinor: 0,
    shareCount: 0,
    ...more,
  });
  const goals = [goal("laptop", 7_000_000), goal("car", 1_000_000)];
  const total = 10_000_000;
  const check = (amountMinor: number, from?: { goalId: string; amountMinor: number }) =>
    checkFromGoal({ currency: "LKR", amountMinor, from }, goals, total);

  it("asks for no goal up to what is in no goal", () => {
    expect(goalRestMinor(goals, "LKR", { amountMinor: 2_000_000, totalMinor: total })).toBe(0);
    expect(check(2_000_000)).toEqual([]);
  });

  it("past it, the rest must be a goal's", () => {
    expect(goalRestMinor(goals, "LKR", { amountMinor: 4_000_000, totalMinor: total })).toBe(2_000_000);
    expect(check(4_000_000)).toEqual(["in_goals"]);
    expect(check(4_000_000, { goalId: "laptop", amountMinor: 1_999_999 })).toEqual(["in_goals"]);
    expect(check(4_000_000, { goalId: "laptop", amountMinor: 2_000_000 })).toEqual([]);
    // More than the rest is fine too: today's take-out from a goal takes it all from the goal.
    expect(check(4_000_000, { goalId: "laptop", amountMinor: 4_000_000 })).toEqual([]);
  });

  it("the goal's part is at most what is left in it and the amount, in its currency", () => {
    expect(check(4_000_000, { goalId: "car", amountMinor: 2_000_000 })).toEqual(["goal_too_much"]);
    expect(check(4_000_000, { goalId: "laptop", amountMinor: 4_000_001 })).toEqual(["goal_too_much"]);
    expect(check(4_000_000, { goalId: "laptop", amountMinor: 0 })).toEqual(["goal_too_much"]);
    expect(check(4_000_000, { goalId: "nobody", amountMinor: 2_000_000 })).toEqual(["goal"]);
    expect(
      checkFromGoal(
        { currency: "USD", amountMinor: 100, from: { goalId: "car", amountMinor: 100 } },
        goals,
        100,
      ),
    ).toEqual(["goal"]);
  });

  it("no single goal covers it: the most in one go is what is in no goal and the fullest goal", () => {
    expect(mostInOneGoMinor(goals, "LKR", total)).toBe(9_000_000);
    expect(check(9_000_000, { goalId: "laptop", amountMinor: 7_000_000 })).toEqual([]);
    expect(check(9_000_001, { goalId: "laptop", amountMinor: 7_000_000 })).toEqual(["in_goals"]);
    expect(mostInOneGoMinor([], "LKR", total)).toBe(total);
  });

  it("more than the savings total is the savings check's to refuse", () => {
    expect(check(10_000_001)).toEqual([]);
  });

  it("goals that already show too much: all of it is a goal's", () => {
    expect(goalRestMinor(goals, "LKR", { amountMinor: 1_000_000, totalMinor: 5_000_000 })).toBe(1_000_000);
    expect(mostInOneGoMinor(goals, "LKR", 5_000_000)).toBe(5_000_000);
  });

  it("Already saved is at most what is in no goal, plus what this goal has", () => {
    expect(goalStartMaxMinor(goals, "LKR", total)).toBe(2_000_000);
    expect(goalStartMaxMinor(goals, "LKR", total, { startMinor: 1_000_000 })).toBe(3_000_000);
    // Already too much: a new goal none, a changed one stays as it was.
    expect(goalStartMaxMinor(goals, "LKR", 5_000_000)).toBe(0);
    expect(goalStartMaxMinor(goals, "LKR", 5_000_000, { startMinor: 1_000_000 })).toBe(1_000_000);
  });

  const anyGoals = fc.array(
    fc.record({
      startMinor: fc.integer({ min: 0, max: 500 }),
      movedMinor: fc.integer({ min: 0, max: 500 }),
      spentMinor: fc.integer({ min: 0, max: 300 }),
    }),
    { maxLength: 5 },
  );
  const made = (list: { startMinor: number; movedMinor: number; spentMinor: number }[]) =>
    list.map((g, i) => goal(`g${i}`, g.startMinor, g));

  it("gives the old answer whenever the goals stay within savings (random)", async () => {
    await fc.assert(
      fc.property(
        anyGoals,
        fc.integer({ min: 0, max: 3000 }),
        fc.integer({ min: 1, max: 1500 }),
        fc.option(fc.nat({ max: 4 }), { nil: undefined }),
        (list, totalMinor, amountMinor, pick) => {
          const all = made(list);
          const g = pick === undefined ? undefined : all[pick];
          const input = { currency: "LKR", amountMinor };
          // The old check: at most the total, and what is left in the goal it names.
          const oldOk = amountMinor <= totalMinor && (!g || checkGoalTakeOut(input, g).length === 0);
          const newOk =
            amountMinor <= totalMinor &&
            checkFromGoal({ ...input, from: g ? { goalId: g.id, amountMinor } : undefined }, all, totalMinor)
              .length === 0;
          const after = all.map((x) => (x === g ? { ...x, takenOutMinor: amountMinor } : x));
          const stays = goalsOverMinor(after, "LKR", totalMinor - amountMinor) === 0;
          if (stays) expect(newOk).toBe(oldOk);
          if (newOk) expect(oldOk).toBe(true);
        },
      ),
    );
  });

  it("goals within savings stay within savings, whatever is taken or changed (random)", async () => {
    await fc.assert(
      fc.property(
        anyGoals,
        fc.integer({ min: 0, max: 1000 }),
        fc.array(
          fc.record({
            what: fc.constantFrom("take", "start", "new"),
            n: fc.integer({ min: 1, max: 1500 }),
            pick: fc.nat({ max: 7 }),
            part: fc.integer({ min: 0, max: 1500 }),
          }),
          { maxLength: 20 },
        ),
        (list, free, steps) => {
          let all = made(list);
          let sum = free + all.reduce((t, g) => t + goalUnspentMinor(g), 0);
          for (const s of steps) {
            const g = all[s.pick];
            if (s.what === "take") {
              const from = g && s.part > 0 ? { goalId: g.id, amountMinor: s.part } : undefined;
              if (s.n > sum) continue;
              if (checkFromGoal({ currency: "LKR", amountMinor: s.n, from }, all, sum).length) continue;
              sum -= s.n;
              all = all.map((x) =>
                x === g && from ? { ...x, loweredMinor: (x.loweredMinor ?? 0) + from.amountMinor } : x,
              );
            } else if (s.what === "start" && g) {
              if (s.n > goalStartMaxMinor(all, "LKR", sum, g)) continue;
              all = all.map((x) => (x === g ? { ...x, startMinor: s.n } : x));
            } else if (s.n <= goalStartMaxMinor(all, "LKR", sum)) {
              all = [...all, goal(`n${all.length}`, s.n)];
            }
            expect(goalsOverMinor(all, "LKR", sum)).toBe(0);
          }
        },
      ),
    );
  });
});

describe("an undo, edit or delete that goals count on (spec 5, SAB-135)", () => {
  const goal = (id: string, startMinor: number, more: Partial<SavingsGoalEntry> = {}) => ({
    id,
    currency: "LKR",
    startMinor,
    movedMinor: 0,
    takenOutMinor: 0,
    spentMinor: 0,
    loweredMinor: 0,
    ...more,
  });
  const lkr = (amountMinor: number, g?: FromGoal) => ({ currency: "LKR", amountMinor, goal: g });
  const kept = (
    goals: ReturnType<typeof goal>[],
    change: ReturnType<typeof lkr> | ReturnType<typeof lkr>[],
    total: number,
    lower?: FromGoal[],
  ) => checkGoalsKept(goals, [change].flat(), () => total, lower);

  it("asks nothing when no goal counts on the money", () => {
    expect(kept([goal("a", 700)], lkr(-300), 1000)).toEqual({ lower: [] });
    expect(kept([], lkr(-300), 100)).toEqual({ lower: [] });
    // Another currency's goal does not count on it.
    expect(kept([goal("a", 700, { currency: "USD" })], lkr(-300), 300)).toEqual({ lower: [] });
  });

  it("asks for the part the goals count on, fullest goal first", () => {
    expect(kept([goal("a", 200), goal("b", 700)], lkr(-300), 1000)).toEqual({
      ask: {
        currency: "LKR",
        needMinor: 200,
        goals: [
          { id: "b", leftMinor: 700 },
          { id: "a", leftMinor: 200 },
        ],
      },
    });
  });

  it("the money's own goal goes down with it, so nothing is asked", () => {
    const own = { goalId: "a", amountMinor: -300 };
    expect(kept([goal("a", 200, { movedMinor: 300 })], lkr(-300, own), 500)).toEqual({ lower: [] });
  });

  it("refuses to take back a goal's own money that was spent or taken out since (SAB-138)", () => {
    const own = (amountMinor: number) => lkr(amountMinor, { goalId: "a", amountMinor });
    const used = (more: Partial<SavingsGoalEntry>, minor: number, start = 0) =>
      kept([goal("a", start, { movedMinor: 300, ...more }), goal("b", 400)], own(minor), 500).used;
    const is = (usedMinor: number, how: string) => ({ goalId: "a", currency: "LKR", usedMinor, how });
    expect(used({ spentMinor: 200 }, -300)).toEqual(is(200, "spent"));
    expect(used({ takenOutMinor: 50 }, -300)).toEqual(is(50, "taken_out"));
    expect(used({ takenOutMinor: 50, spentMinor: 200 }, -300)).toEqual(is(250, "both"));
    // The rest of the goal covers the spend.
    expect(used({ spentMinor: 200 }, -100)).toBeUndefined();
    expect(used({ spentMinor: 200 }, -300, 200)).toBeUndefined();
    // Spent past the goal before: only what this adds.
    expect(used({ spentMinor: 400 }, -50)).toEqual(is(50, "spent"));
    // Putting money in, or undoing the spend itself, is never refused.
    expect(used({ spentMinor: 400 }, 50)).toBeUndefined();
    // What the goal was lowered by is asked about, not refused.
    expect(used({ loweredMinor: 200 }, -300)).toBeUndefined();
    // An answer to the question can't get past it.
    expect(
      kept([goal("a", 0, { movedMinor: 300, spentMinor: 200 }), goal("b", 400)], own(-300), 500, [
        { goalId: "b", amountMinor: 200 },
      ]).used,
    ).toEqual(is(200, "spent"));
  });

  it("goals already over savings: asks only for what this adds", () => {
    expect(kept([goal("a", 700)], lkr(-100), 500).ask?.needMinor).toBe(100);
    expect(kept([goal("a", 700)], lkr(100), 500)).toEqual({ lower: [] });
  });

  it("savings gone below zero: at most what the goals hold", () => {
    expect(kept([goal("a", 700)], lkr(-1000), 800).ask?.needMinor).toBe(700);
  });

  it("takes only a lowering of exactly that, off goals that hold it", () => {
    const goals = [goal("a", 200), goal("b", 700)];
    const ok = [{ goalId: "b", amountMinor: 200 }];
    expect(kept(goals, lkr(-300), 1000, ok)).toEqual({ lower: ok });
    for (const bad of [
      [{ goalId: "b", amountMinor: 199 }],
      [{ goalId: "b", amountMinor: 201 }],
      [{ goalId: "x", amountMinor: 200 }],
      [
        { goalId: "b", amountMinor: 100 },
        { goalId: "b", amountMinor: 100 },
      ],
      [
        { goalId: "a", amountMinor: 201 },
        { goalId: "b", amountMinor: -1 },
      ],
    ]) {
      expect(kept(goals, lkr(-300), 1000, bad).ask?.needMinor).toBe(200);
    }
    // Nothing to ask: what was sent is not written.
    expect(kept(goals, lkr(-50), 1000, ok)).toEqual({ lower: [] });
  });

  it("each currency by itself", () => {
    const goals = [goal("a", 500), goal("d", 80, { currency: "USD" })];
    const changes = [lkr(-100), { currency: "USD", amountMinor: -30 }];
    const totalOf = (c: string) => (c === "USD" ? 80 : 500);
    const a = { goalId: "a", amountMinor: 100 };
    const d = { goalId: "d", amountMinor: 30 };
    expect(checkGoalsKept(goals, changes, totalOf).ask?.currency).toBe("LKR");
    expect(checkGoalsKept(goals, changes, totalOf, [a]).ask).toMatchObject({
      currency: "USD",
      needMinor: 30,
    });
    expect(checkGoalsKept(goals, changes, totalOf, [d, a])).toEqual({ lower: [a, d] });
  });

  it("which goal: the picked one when it can give it all, else the fullest first", () => {
    const goals = [
      { id: "b", leftMinor: 700 },
      { id: "a", leftMinor: 200 },
    ];
    expect(goalsCanGive({ needMinor: 200, goals })).toHaveLength(2);
    expect(lowerFor({ needMinor: 200, goals })).toEqual([{ goalId: "b", amountMinor: 200 }]);
    expect(lowerFor({ needMinor: 200, goals }, "a")).toEqual([{ goalId: "a", amountMinor: 200 }]);
    expect(lowerFor({ needMinor: 300, goals }, "a")).toEqual([{ goalId: "b", amountMinor: 300 }]);
    expect(lowerFor({ needMinor: 800, goals })).toEqual([
      { goalId: "b", amountMinor: 700 },
      { goalId: "a", amountMinor: 100 },
    ]);
  });

  it("goals within savings stay within savings, whatever is taken, undone or changed (random)", async () => {
    const step = fc.record({
      what: fc.constantFrom("put", "take", "spend", "undo", "edit"),
      n: fc.integer({ min: 1, max: 900 }),
      goal: fc.option(fc.nat({ max: 3 }), { nil: undefined }),
      pick: fc.nat({ max: 20 }),
    });
    await fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 500 }), { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 0, max: 500 }),
        fc.array(step, { maxLength: 30 }),
        (starts, free, steps) => {
          let all = starts.map((n, i) => goal(`g${i}`, n));
          let sum = free + starts.reduce((t, n) => t + n, 0);
          let puts: { amountMinor: number; goalId?: string }[] = [];
          for (const s of steps) {
            const g = s.goal === undefined ? undefined : all[s.goal];
            if (s.what === "put") {
              // Below zero, money for a goal fills the hole first: the warning says so (SAB-138).
              if (g && sum < 0) continue;
              puts.push({ amountMinor: s.n, goalId: g?.id });
              sum += s.n;
              if (g) all = all.map((x) => (x === g ? { ...x, movedMinor: x.movedMinor + s.n } : x));
            } else if (s.what === "spend") {
              const spentMinor = Math.min(s.n, g ? goalUnspentMinor(g) : 0, sum);
              if (spentMinor <= 0) continue;
              sum -= spentMinor;
              all = all.map((x) => (x === g ? { ...x, spentMinor: x.spentMinor + spentMinor } : x));
            } else if (s.what === "take") {
              if (s.n > sum) continue;
              const from = g && { goalId: g.id, amountMinor: Math.min(s.n, goalUnspentMinor(g)) };
              const part = from?.amountMinor ? from : undefined;
              if (checkFromGoal({ currency: "LKR", amountMinor: s.n, from: part }, all, sum).length) continue;
              sum -= s.n;
              all = all.map((x) =>
                x.id === part?.goalId ? { ...x, loweredMinor: x.loweredMinor + part.amountMinor } : x,
              );
            } else {
              const put = puts[s.pick % (puts.length || 1)];
              if (!put) continue;
              const to = s.what === "undo" ? 0 : s.n;
              const by = to - put.amountMinor;
              const own = put.goalId ? { goalId: put.goalId, amountMinor: by } : undefined;
              const first = kept(all, lkr(by, own), sum);
              if (first.used) {
                // Its money was spent: nothing moves (SAB-138).
                const own = all.find((x) => x.id === first.used?.goalId);
                expect((own?.spentMinor ?? 0) + (own?.takenOutMinor ?? 0)).toBeGreaterThanOrEqual(
                  first.used.usedMinor,
                );
                continue;
              }
              const lower = first.ask ? lowerFor(first.ask, g?.id) : [];
              expect(kept(all, lkr(by, own), sum, lower)).toEqual({ lower });
              sum += by;
              puts = to
                ? puts.map((p) => (p === put ? { ...p, amountMinor: to } : p))
                : puts.filter((p) => p !== put);
              all = all.map((x) => ({
                ...x,
                movedMinor: x.movedMinor + (x.id === own?.goalId ? by : 0),
                loweredMinor: x.loweredMinor + (lower.find((l) => l.goalId === x.id)?.amountMinor ?? 0),
              }));
            }
            expect(goalsOverMinor(all, "LKR", sum)).toBe(0);
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});
