import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  addDays,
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
};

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
    let asked = 0;
    for (let i = 0; i < 60; i++) {
      const what = next(3);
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
      } else {
        const change = waiting.splice(next(waiting.length), 1)[0] as Change;
        let res = await run(u, change);
        if (res.status === 409) {
          asked++;
          const ask = await res.json<Ask>();
          res = await run(u, change, lowerFor(ask, ask.goals[next(ask.goals.length)]?.id));
        }
        // Savings already spent: an income's edit is refused, as before.
        expect([200, 400]).toContain(res.status);
      }
      expect(overOf(await nowOf(u))).toBe(0);
    }
    expect(asked).toBeGreaterThan(3);
  });
});
