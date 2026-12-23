import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  addDays,
  freeIn,
  freeMoney,
  goalsOverMinor,
  goalUnspentMinor,
  lowerFor,
  suggestSalaryDay,
  todayIn,
} from "../../src/money";
import { type CurrentData, entriesOf } from "../../src/money/reminder-words";
import { GOALS_SAVED, type GoalsSavedRow, goalsSavedOf } from "../../src/worker/savings-goals";
import { call, signIn } from "./helpers";

// SAB-135 · An undo, an edit or a delete that goals count on asks first (spec 5): refused with
// what to ask, then taken with the goals lowered by just that. Rs 50,000 in savings to start.
// SAB-138 · So do a dollar change's gain and salary day's leftover; money spent from its goal is refused.

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());
const id = () => crypto.randomUUID();
const later = (days: number) => addDays(today(), days);
const send = (method: string, path: string, body: unknown, cookie: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

interface Now {
  goals: GoalsSavedRow[];
  savings: { currency: string; amountMinor: number }[];
}
/** Savings as the app shows them, and the goals' own sums. */
const nowOf = async (u: { cookie: string; id: string }): Promise<Now> => {
  const n = await (await call("/api/current", {}, u.cookie)).json<Now>();
  const { results } = await env.DB.prepare(GOALS_SAVED).bind(u.id).all<GoalsSavedRow>();
  return { savings: n.savings, goals: goalsSavedOf(results) };
};
/** Sends free money to savings, or to a goal. */
const give = async (u: User, amountMinor: number, targetId: string | null = null) => {
  const now = await (await call("/api/current", {}, u.cookie)).json<CurrentData>();
  const freeMinor = freeMoney(entriesOf(now));
  const b = {
    id: id(),
    to: targetId ? "goal" : "savings",
    targetId,
    currency: "LKR",
    amountMinor,
    freeMinor,
  };
  await u.post("/api/free-money", b);
  return b.id;
};
const totalOf = (n: Now, currency = "LKR") =>
  n.savings.reduce((t, l) => t + (l.currency === currency ? l.amountMinor : 0), 0);
const overOf = (n: Now, currency = "LKR") => goalsOverMinor(n.goals, currency, totalOf(n, currency));

async function setUp(heldMinor = 9_000_000) {
  const u = await signIn("second");
  for (const t of [
    "goal_lowered",
    "savings_goal",
    "savings_movement",
    "person_debt",
    "recurring_commitment",
    "pot",
    "cycle",
    "settings",
  ]) {
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  }
  const cycleId = id();
  const first = {
    settingsId: id(),
    cycleId,
    incomeId: id(),
    salaryIncomeId: id(),
    heldSalaryMinor: 100_000,
    countingRateId: id(),
    countingRate: "300",
    salaryCurrency: "USD",
    spendingCurrency: "LKR",
    homeTimeZone: TZ,
    usualPayDay: 25,
    heldMinor,
    expectedSalaryOn: suggestSalaryDay(today(), 25),
    commitments: [],
    pots: [],
  };
  expect((await send("POST", "/api/first-use", first, u.cookie)).status).toBe(201);
  await env.DB.prepare("update cycle set started_on = ? where id = ?").bind(later(-20), cycleId).run();
  const post = async (path: string, body: object) => {
    const res = await send("POST", path, body, u.cookie);
    expect(res.status, `${path} ${await res.clone().text()}`).toBe(201);
  };
  await post("/api/savings-movements", { id: id(), kind: "put_in", amountMinor: 5_000_000 });
  return { ...u, post };
}
type User = Awaited<ReturnType<typeof setUp>>;

const goal = async (u: User, name: string, startMinor: number, more: object = {}) => {
  const g = { id: id(), name, targetMinor: 60_000_000, byOn: later(200), startMinor, ...more };
  await u.post("/api/savings-goals", g);
  return g.id;
};

interface Ask {
  error: string;
  currency: string;
  needMinor: number;
  goals: { id: string; name: string; leftMinor: number }[];
}
type Change = readonly [method: string, path: string, body?: object];
const run = (u: User, [method, path, body]: Change, lower?: object[]) =>
  send(method, path, body || lower ? { ...body, lower } : undefined, u.cookie);

/** Each way puts Rs 10,000 in savings of no goal and gives the change that takes it out again. */
const WAYS: Record<string, (u: User) => Promise<Change>> = {
  "Undo of a Put in": async (u) => {
    const b = { id: id(), kind: "put_in", amountMinor: 1_000_000 };
    await u.post("/api/savings-movements", b);
    return ["DELETE", `/api/savings-movements/${b.id}`];
  },
  "Undo of free money sent to savings": async (u) => {
    return ["DELETE", `/api/savings-movements/${await give(u, 1_000_000)}`];
  },
  "Undo of income sent to savings": async (u) => {
    const b = { id: id(), kind: "extra", amountMinor: 1_500_000, toSavingsMinor: 1_000_000 };
    await u.post("/api/incomes", b);
    return ["DELETE", `/api/incomes/${b.id}`];
  },
  "an income's savings part made smaller": async (u) => {
    const b = { id: id(), kind: "extra", amountMinor: 3_000_000, toSavingsMinor: 1_500_000 };
    await u.post("/api/incomes", b);
    return [
      "PATCH",
      `/api/incomes/${b.id}`,
      { kind: "extra", amountMinor: 3_000_000, toSavingsMinor: 500_000 },
    ];
  },
  "money borrowed deleted": async (u) => {
    const b = { id: id(), incomeId: id(), amountMinor: 2_000_000, toSavingsMinor: 1_000_000 };
    await u.post("/api/people", { ...b, direction: "borrowed", personName: "Kamal" });
    return ["DELETE", `/api/people/${b.id}`];
  },
  "money paid back changed": async (u) => {
    const [debt, back] = [id(), id()];
    await u.post("/api/people", { id: debt, direction: "lent", personName: "Kamal", amountMinor: 2_000_000 });
    await u.post(`/api/people/${debt}/back`, { id: back, amountMinor: 1_500_000, toSavingsMinor: 1_200_000 });
    const body = { amountMinor: 1_500_000, toSavingsMinor: 200_000 };
    return ["PATCH", `/api/people/${debt}/back/${back}`, body];
  },
  "money paid back undone": async (u) => {
    const [debt, back] = [id(), id()];
    await u.post("/api/people", { id: debt, direction: "lent", personName: "Kamal", amountMinor: 2_000_000 });
    await u.post(`/api/people/${debt}/back`, { id: back, amountMinor: 1_500_000, toSavingsMinor: 1_000_000 });
    return ["DELETE", `/api/incomes/${back}`];
  },
  "a set-aside's move undone": async (u) => ["DELETE", `/api/payments/${(await setAside(u)).paid}`],
  "a set-aside's move made smaller": async (u) => {
    const { paid } = await setAside(u, 1_600_000);
    return ["PATCH", `/api/payments/${paid}`, { amountMinor: 600_000 }];
  },
  "a set-aside deleted": async (u) => ["DELETE", `/api/commitments/${(await setAside(u)).kept}`],
  "a set-aside switched to a bill": async (u) => [
    "PATCH",
    `/api/commitments/${(await setAside(u)).kept}`,
    { kind: "bill" },
  ],
  "a dollar change with a rate gain removed (SAB-138)": async (u) => [
    "DELETE",
    `/api/conversions/${await change(u, 4_000_000)}`,
  ],
};

/** Changes $100 for rupees, all of it for a bill set aside at Rs 300: past that is a gain. */
async function change(u: User, receivedMinor: number) {
  const now = await (await call("/api/current", {}, u.cookie)).json<CurrentData>();
  const bill = { id: id(), name: "Rent", dueOn: today() };
  const plannedMinor = 3_000_000 + freeIn(entriesOf(now), "LKR");
  if (plannedMinor > 0) await u.post("/api/commitments", { ...bill, plannedMinor });
  const b = { id: id(), givenMinor: 10_000, receivedMinor, doneOn: today() };
  await u.post("/api/conversions", b);
  if (plannedMinor > 0) expect((await run(u, ["DELETE", `/api/commitments/${bill.id}`])).status).toBe(200);
  return b.id;
}

async function setAside(u: User, amountMinor = 1_000_000) {
  const [kept, paid] = [id(), id()];
  await u.post("/api/commitments", {
    id: kept,
    kind: "savings",
    name: "Rainy day",
    plannedMinor: 2_000_000,
    dueOn: today(),
  });
  await u.post(`/api/commitments/${kept}/payments`, { id: paid, amountMinor, paidOn: today() });
  return { kept, paid };
}

describe("an undo, edit or delete that goals count on (SAB-135)", () => {
  for (const [name, way] of Object.entries(WAYS)) {
    it(`${name}: one go when no goal counts on it`, async () => {
      const u = await setUp();
      const change = await way(u);
      const before = totalOf(await nowOf(u));
      await goal(u, "Laptop", before - 1_000_000);
      const res = await run(u, change);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ lowered: [] });
      const after = await nowOf(u);
      expect(totalOf(after)).toBe(before - 1_000_000);
      expect(overOf(after)).toBe(0);
    });

    it(`${name}: asks naming the goals, writes nothing, then lowers the one picked`, async () => {
      const u = await setUp();
      const change = await way(u);
      const before = totalOf(await nowOf(u));
      const car = await goal(u, "Car", 1_000_000);
      // Rs 4,000 of it is in no goal, Rs 6,000 is counted on.
      const laptop = await goal(u, "Laptop", before - 1_400_000);
      const first = await run(u, change);
      expect(first.status).toBe(409);
      const ask = await first.json<Ask>();
      expect(ask).toEqual({
        error: "in_goals",
        currency: "LKR",
        needMinor: 600_000,
        goals: [
          { id: laptop, name: "Laptop", leftMinor: before - 1_400_000 },
          { id: car, name: "Car", leftMinor: 1_000_000 },
        ],
      });
      expect(totalOf(await nowOf(u))).toBe(before);
      // Too little: still asked.
      expect((await run(u, change, [{ goalId: car, amountMinor: 599_999 }])).status).toBe(409);

      const res = await run(u, change, lowerFor(ask, car));
      expect(res.status).toBe(200);
      const { lowered } = await res.json<{ lowered: string[] }>();
      expect(lowered).toHaveLength(1);
      const after = await nowOf(u);
      expect(totalOf(after)).toBe(before - 1_000_000);
      expect(overOf(after)).toBe(0);
      expect(after.goals.find((g) => g.id === car)?.loweredMinor).toBe(600_000);
      expect(after.goals.find((g) => g.id === laptop)?.loweredMinor).toBe(0);
      // Its own Undo, once the money is back.
      await u.post("/api/savings-movements", { id: id(), kind: "put_in", amountMinor: 1_000_000 });
      expect((await run(u, ["DELETE", `/api/goal-lowered/${lowered[0]}`])).status).toBe(200);
      expect(overOf(await nowOf(u))).toBe(0);
    });
  }

  it("money moved into a goal goes down with its own goal: nothing is asked", async () => {
    const u = await setUp();
    const laptop = await goal(u, "Laptop", 0);
    const sent = await give(u, 1_000_000, laptop);
    await goal(u, "Car", 5_000_000);
    expect((await run(u, ["DELETE", `/api/savings-movements/${sent}`])).status).toBe(200);
    expect(overOf(await nowOf(u))).toBe(0);
  });

  it("a dollar change at a loss is undone in one tap: savings never had it (SAB-138)", async () => {
    const u = await setUp();
    const lost = await change(u, 2_900_000);
    await goal(u, "Laptop", 5_000_000);
    const res = await run(u, ["DELETE", `/api/conversions/${lost}`]);
    expect([res.status, await res.json()]).toEqual([200, { ok: true, lowered: [] }]);
    expect(totalOf(await nowOf(u))).toBe(5_000_000);
  });

  for (const [out, undoOf, how] of [
    ["goal_spend", "spent from it", "spent"],
    ["take_out", "taken out of it", "taken_out"],
  ] as const) {
    it(`money moved into a goal and ${undoOf} since: refused until that is undone (SAB-138)`, async () => {
      const u = await setUp();
      const laptop = await goal(u, "Laptop", 0);
      const sent = await give(u, 2_000_000, laptop);
      const spend = { id: id(), kind: out, goalId: laptop, amountMinor: 1_500_000, note: "Deposit" };
      await u.post("/api/savings-movements", spend);
      await goal(u, "Car", 5_000_000);
      const before = await nowOf(u);
      const undo: Change = ["DELETE", `/api/savings-movements/${sent}`];
      for (const lower of [undefined, [{ goalId: laptop, amountMinor: 500_000 }]]) {
        const res = await run(u, undo, lower);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({
          error: "goal_used",
          goalId: laptop,
          name: "Laptop",
          currency: "LKR",
          usedMinor: 1_500_000,
          how,
        });
      }
      expect(await nowOf(u)).toEqual(before);
      const res = await run(u, ["DELETE", `/api/savings-movements/${spend.id}`]);
      expect(await res.json()).toMatchObject({ was: { movedOn: today(), placeId: null } });
      expect((await run(u, undo)).status).toBe(200);
      const after = await nowOf(u);
      expect([totalOf(after), overOf(after)]).toEqual([5_000_000, 0]);
    });
  }

  it("a goal's own share undone after its money was spent: refused the same (SAB-138)", async () => {
    const u = await setUp();
    const [share, paid, spend] = [id(), id(), id()];
    const laptop = await goal(u, "Laptop", 0, { share: { id: share, plannedMinor: 1_000_000 } });
    await u.post(`/api/commitments/${share}/payments`, { id: paid, amountMinor: 1_000_000, paidOn: today() });
    await u.post("/api/savings-movements", {
      id: spend,
      kind: "goal_spend",
      goalId: laptop,
      amountMinor: 1_000_000,
      note: "Bag",
    });
    const undo: Change = ["DELETE", `/api/payments/${paid}`];
    const res = await run(u, undo);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "goal_used", usedMinor: 1_000_000, how: "spent" });
    expect((await run(u, ["DELETE", `/api/savings-movements/${spend}`])).status).toBe(200);
    expect((await run(u, undo)).status).toBe(200);
    expect(totalOf(await nowOf(u))).toBe(5_000_000);
  });

  it("a removed goal spend is put back on its own day, not before this cycle or after today (SAB-138)", async () => {
    const u = await setUp();
    const laptop = await goal(u, "Laptop", 1_000_000);
    const spend = { id: id(), kind: "goal_spend", goalId: laptop, amountMinor: 1_000, note: "Bag" };
    for (const movedOn of [later(1), later(-21), "soon"]) {
      const res = await run(u, ["POST", "/api/savings-movements", { ...spend, movedOn }]);
      expect([res.status, await res.json()]).toEqual([400, { error: "invalid", problems: ["moved_on"] }]);
    }
    await u.post("/api/savings-movements", { ...spend, movedOn: later(-3) });
    const { savings } = await (await call("/api/current", {}, u.cookie)).json<{
      savings: { id: string; on: string }[];
    }>();
    expect(savings.find((l) => l.id === spend.id)?.on).toBe(later(-3));
  });

  it("savings below zero, then money moved into a goal: the goals show just what is missing (SAB-138)", async () => {
    const u = await setUp();
    const put = id();
    await u.post("/api/savings-movements", { id: put, kind: "put_in", amountMinor: 1_000_000 });
    await u.post("/api/savings-movements", { id: id(), kind: "take_out", amountMinor: 5_500_000 });
    expect((await run(u, ["DELETE", `/api/savings-movements/${put}`])).status).toBe(200);
    expect(totalOf(await nowOf(u))).toBe(-500_000);
    const laptop = await goal(u, "Laptop", 0);
    await give(u, 2_000_000, laptop);
    const n = await nowOf(u);
    // The first Rs 5,000 filled the hole: the warning's amount (#231).
    expect([totalOf(n), overOf(n)]).toEqual([1_500_000, 500_000]);
  });

  describe("Undo salary day (SAB-138)", () => {
    const salaryDay = async (u: User, toSavingsMinor: number, goalSends: object[] = []) => {
      const cycleId = id();
      await u.post("/api/salary-day", {
        cycleId,
        incomeId: id(),
        salaryMinor: 200_000,
        receivedOn: today(),
        expectedSalaryOn: later(30),
        commitments: [],
        pots: [],
        goalSends,
        close: {
          closeId: id(),
          leftoverIncomeId: id(),
          salaryCloseId: id(),
          salaryLeftoverIncomeId: id(),
          unpaid: [],
          inHandMinor: null,
          toSavingsMinor,
          overspend: null,
        },
      });
      return ["POST", "/api/salary-day/undo", { cycleId }] as Change;
    };

    it("asks when a goal counts on the leftover saved that day, else one tap", async () => {
      const u = await setUp();
      const undo = await salaryDay(u, 1_000_000);
      expect(totalOf(await nowOf(u))).toBe(6_000_000);
      const laptop = await goal(u, "Laptop", 5_600_000);
      const first = await run(u, undo);
      expect(first.status).toBe(409);
      const ask = await first.json<Ask>();
      expect(ask).toMatchObject({ error: "in_goals", currency: "LKR", needMinor: 600_000 });
      expect(totalOf(await nowOf(u))).toBe(6_000_000);
      const res = await run(u, undo, lowerFor(ask, laptop));
      expect([res.status, await res.json()]).toEqual([200, { ok: true, lowered: [expect.any(String)] }]);
      const after = await nowOf(u);
      expect([totalOf(after), overOf(after)]).toEqual([5_000_000, 0]);

      const again = await salaryDay(u, 1_000_000);
      expect((await run(u, again)).status).toBe(200);
      expect(overOf(await nowOf(u))).toBe(0);
    });

    it("leftover sent to a goal goes down with it: nothing is asked", async () => {
      const u = await setUp();
      const laptop = await goal(u, "Laptop", 0);
      await goal(u, "Car", 5_000_000);
      const undo = await salaryDay(u, 0, [{ id: id(), goalId: laptop, amountMinor: 1_000_000 }]);
      expect(totalOf(await nowOf(u))).toBe(6_000_000);
      const res = await run(u, undo);
      expect([res.status, await res.json()]).toEqual([200, { ok: true, lowered: [] }]);
      const after = await nowOf(u);
      expect([totalOf(after), overOf(after)]).toEqual([5_000_000, 0]);
    });

    it("a goal's share and a set-aside marked paid that day leave savings too", async () => {
      const u = await setUp();
      const [share, rainy] = [id(), id()];
      const laptop = await goal(u, "Laptop", 0, { share: { id: share, plannedMinor: 700_000 } });
      const set = { kind: "savings", dueOn: today() };
      await u.post("/api/commitments", { ...set, id: rainy, name: "Rainy day", plannedMinor: 300_000 });
      const cycleId = id();
      await u.post("/api/salary-day", {
        cycleId,
        incomeId: id(),
        salaryMinor: 200_000,
        receivedOn: today(),
        expectedSalaryOn: later(30),
        commitments: [],
        pots: [],
        close: {
          closeId: id(),
          leftoverIncomeId: id(),
          salaryCloseId: id(),
          salaryLeftoverIncomeId: id(),
          unpaid: [share, rainy].map((k) => ({ id: k, choice: "paid", newId: id() })),
          inHandMinor: null,
          toSavingsMinor: 0,
          overspend: null,
        },
      });
      const paid = await nowOf(u);
      expect(totalOf(paid)).toBe(6_000_000);
      expect(paid.goals.find((g) => g.id === laptop)?.movedMinor).toBe(700_000);
      const car = await goal(u, "Car", 5_300_000);
      const undo: Change = ["POST", "/api/salary-day/undo", { cycleId }];
      const first = await run(u, undo);
      expect(first.status).toBe(409);
      expect(await first.json()).toMatchObject({ error: "in_goals", needMinor: 300_000 });
      expect((await run(u, undo, [{ goalId: car, amountMinor: 300_000 }])).status).toBe(200);
      const after = await nowOf(u);
      expect([totalOf(after), overOf(after)]).toEqual([5_000_000, 0]);
    });
  });

  it("an income moved to the other currency: the goals of the currency it leaves", async () => {
    const u = await setUp();
    const b = { id: id(), kind: "extra", amountMinor: 1_000_000, toSavingsMinor: 1_000_000 };
    await u.post("/api/incomes", b);
    const laptop = await goal(u, "Laptop", 6_000_000);
    const change: Change = [
      "PATCH",
      `/api/incomes/${b.id}`,
      { kind: "extra", currency: "USD", amountMinor: 20_000, toSavingsMinor: 20_000 },
    ];
    const first = await run(u, change);
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({ currency: "LKR", needMinor: 1_000_000 });
    expect((await run(u, change, [{ goalId: laptop, amountMinor: 1_000_000 }])).status).toBe(200);
    const after = await nowOf(u);
    expect([overOf(after), totalOf(after, "USD")]).toEqual([0, 20_000]);
  });

  it("never lowers another user's goal", async () => {
    const u = await setUp();
    const change = await WAYS["Undo of a Put in"]?.(u);
    if (!change) throw new Error("no way");
    await goal(u, "Laptop", 6_000_000);
    const other = await signIn("demo");
    const theirs = id();
    await env.DB.prepare(
      `insert into savings_goal (id, user_id, name, currency, target_minor, by_on, start_minor, stopped, created_at, updated_at)
        values (?, ?, 'Theirs', 'LKR', 9000000, ?, 5000000, 0, 0, 0)`,
    )
      .bind(theirs, other.id, later(100))
      .run();
    expect((await run(u, change, [{ goalId: theirs, amountMinor: 1_000_000 }])).status).toBe(409);
    const n = await env.DB.prepare("select count(*) as n from goal_lowered where goal_id = ?")
      .bind(theirs)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("the rule is true after each of many takes, undos and edits (random)", async () => {
    const u = await setUp();
    let seed = 135;
    // A fixed row of numbers, so a failure comes back the same.
    const next = (n: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return Math.floor((seed / 2_147_483_647) * n);
    };
    await goal(u, "Laptop", 2_000_000);
    await goal(u, "Car", 1_500_000);
    const names = Object.keys(WAYS);
    const waiting: Change[] = [];
    /** What was spent from a goal, or taken out of it: undone first when a move is refused (SAB-138). */
    const outs: { goalId: string; undo: Change }[] = [];
    let asked = 0;
    let refused = 0;
    /** Does it the way he would: answers the question, or undoes first what it says to. */
    const settle = async (change: Change): Promise<Response> => {
      const before = await nowOf(u);
      const res = await run(u, change);
      if (res.status !== 409) return res;
      expect(await nowOf(u)).toEqual(before);
      const ask = await res.json<Ask & { goalId: string }>();
      if (ask.error === "in_goals") {
        asked++;
        return run(u, change, lowerFor(ask, ask.goals[next(ask.goals.length)]?.id));
      }
      expect(ask.error).toBe("goal_used");
      refused++;
      // Undoing what was spent or taken out is always a way on.
      const at = outs.findIndex((o) => o.goalId === ask.goalId);
      expect(at).toBeGreaterThanOrEqual(0);
      const [out] = outs.splice(at, 1);
      expect((await settle((out as (typeof outs)[number]).undo)).status).toBe(200);
      expect(overOf(await nowOf(u))).toBe(0);
      return settle(change);
    };
    for (let i = 0; i < 90; i++) {
      const what = next(5);
      const n = await nowOf(u);
      const free = -n.goals.reduce((t, g) => t + goalUnspentMinor(g), 0);
      const inNone = totalOf(n) + free;
      if (what === 0 || !waiting.length) {
        const way = WAYS[names[next(names.length)] as string];
        if (way) waiting.push(await way(u));
      } else if (what === 1 && inNone > 0) {
        // Some of what is in no goal: put toward a goal, or taken out.
        const amountMinor = next(2) ? inNone : 1 + next(inNone);
        const g = n.goals[next(n.goals.length)];
        if (g && next(2)) {
          const res = await run(u, [
            "PATCH",
            `/api/savings-goals/${g.id}`,
            { startMinor: g.startMinor + amountMinor },
          ]);
          expect(res.status).toBe(200);
        } else await u.post("/api/savings-movements", { id: id(), kind: "take_out", amountMinor });
      } else if (what === 3 && totalOf(n) >= 0) {
        // Money moved into a goal (SAB-138); below zero it fills the hole first: its own test.
        const g = n.goals[next(n.goals.length)] as GoalsSavedRow;
        const sent = await give(u, 1 + next(500_000), g.id);
        waiting.push(["DELETE", `/api/savings-movements/${sent}`]);
      } else if (what === 4 && next(4) === 0 && inNone >= 0 && n.goals.some((g) => goalUnspentMinor(g) > 0)) {
        // Savings said to be gone, some of it a goal's (SAB-136): no spend or take-out of that goal.
        const full = n.goals.filter((g) => goalUnspentMinor(g) > 0);
        const g = full[next(full.length)] as GoalsSavedRow;
        const part = 1 + next(goalUnspentMinor(g));
        const b = {
          id: id(),
          kind: "gone",
          amountMinor: inNone + part,
          fromGoal: { goalId: g.id, amountMinor: part },
        };
        await u.post("/api/savings-movements", b);
        waiting.push(["DELETE", `/api/savings-movements/${b.id}`]);
      } else if (what === 4 && n.goals.some((g) => goalUnspentMinor(g) > 0)) {
        // Spent from a goal, or taken out of it: often all it holds.
        const full = n.goals.filter((g) => goalUnspentMinor(g) > 0);
        const g = full[next(full.length)] as GoalsSavedRow;
        const holds = goalUnspentMinor(g);
        const b = {
          id: id(),
          kind: next(2) ? "goal_spend" : "take_out",
          goalId: g.id,
          amountMinor: next(3) ? holds : 1 + next(holds),
          note: "Bag",
        };
        await u.post("/api/savings-movements", b);
        outs.push({ goalId: g.id, undo: ["DELETE", `/api/savings-movements/${b.id}`] });
      } else {
        const change = waiting.splice(next(waiting.length), 1)[0] as Change;
        const res = await settle(change);
        // Savings already spent: an income's edit is refused, as before.
        expect([200, 400]).toContain(res.status);
      }
      expect(overOf(await nowOf(u))).toBe(0);
    }
    expect(asked).toBeGreaterThan(3);
    expect(refused).toBeGreaterThan(1);
  }, 60_000);
});
