import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, freeMoney, suggestSalaryDay, todayIn } from "../../src/money";
import { type CurrentData, entriesOf } from "../../src/money/reminder-words";
import { call, signIn } from "./helpers";

// SAB-128 · Free money sent to savings, goals, pots and commitments: any day, and on salary day.

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());
const id = () => crypto.randomUUID();
const later = (days: number) => addDays(today(), days);

type Current = CurrentData & {
  undoSalaryDay: boolean;
  savings: { id: string; kind: string; amountMinor: number; goalId: string | null; cycleId: string }[];
  commitments: { id: string; plannedMinor: number; keptMinor: number }[];
  pots: { id: string; amountMinor: number | null; usualAmountMinor: number }[];
  recurring: { id: string; usualAmountMinor: number }[];
};

const send = (method: string, path: string, body: unknown, cookie: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);
const currentOf = async (cookie: string) => (await call("/api/current", {}, cookie)).json<Current>();
const freeOf = async (cookie: string) => freeMoney(entriesOf(await currentOf(cookie)));

/** First use done 20 days ago: Rs 90,000 held; the next salary 10 days from now. */
async function setUp() {
  const u = await signIn("second");
  for (const t of ["savings_goal", "savings_movement", "recurring_commitment", "pot", "cycle", "settings"]) {
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  }
  const cycleId = id();
  const res = await send(
    "POST",
    "/api/first-use",
    {
      settingsId: id(),
      cycleId,
      incomeId: id(),
      salaryCurrency: "LKR",
      spendingCurrency: "LKR",
      homeTimeZone: TZ,
      usualPayDay: 25,
      heldMinor: 9_000_000,
      expectedSalaryOn: suggestSalaryDay(today(), 25),
    },
    u.cookie,
  );
  expect(res.status).toBe(201);
  await env.DB.prepare("update cycle set started_on = ?, expected_salary_on = ? where id = ?")
    .bind(later(-20), later(10), cycleId)
    .run();
  return { ...u, cycleId };
}

async function addBill(cookie: string, plannedMinor: number, dueOn: string) {
  const k = id();
  const res = await send("POST", "/api/commitments", { id: k, name: "Rent", plannedMinor, dueOn }, cookie);
  expect(res.status).toBe(201);
  return k;
}
async function addPot(cookie: string, amountMinor: number) {
  const p = id();
  const body = { id: p, allocationId: id(), name: "Groceries", usualAmountMinor: 1_800_000, amountMinor };
  expect((await send("POST", "/api/pots", body, cookie)).status).toBe(201);
  return p;
}
/** A goal of its own row, with no share yet. */
async function addGoal(
  userId: string,
  targetMinor: number,
  more: { stopped?: number; currency?: string } = {},
) {
  const g = id();
  await env.DB.prepare(
    `insert into savings_goal (id, user_id, name, currency, target_minor, by_on, start_minor, stopped, created_at, updated_at)
     values (?, ?, 'Wedding', ?, ?, ?, 0, ?, 1, 1)`,
  )
    .bind(g, userId, more.currency ?? "LKR", targetMinor, later(200), more.stopped ?? 0)
    .run();
  return g;
}

const give = async (cookie: string, to: string, targetId: string | null, amountMinor: number, more = {}) => {
  const b = {
    id: id(),
    to,
    targetId,
    currency: "LKR",
    amountMinor,
    freeMinor: await freeOf(cookie),
    ...more,
  };
  const res = await send("POST", "/api/free-money", b, cookie);
  return { b, status: res.status, body: await res.json<Record<string, unknown>>() };
};

describe("use free money, any day of the cycle", () => {
  it("to savings and to a goal: a savings line, free money down by it, Undo deletes it", async () => {
    const { cookie, id: userId } = await setUp();
    const goalId = await addGoal(userId, 5_000_000);
    const a = await give(cookie, "savings", null, 1_000_000);
    const b = await give(cookie, "goal", goalId, 2_000_000);
    expect([a.status, b.status]).toEqual([201, 201]);
    const cur = await currentOf(cookie);
    expect(cur.savings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: a.b.id, kind: "from_free", amountMinor: 1_000_000 }),
        expect.objectContaining({ id: b.b.id, kind: "from_free", amountMinor: 2_000_000, goalId }),
      ]),
    );
    expect(await freeOf(cookie)).toBe(6_000_000);
    // The goal takes at most what is still to save.
    expect((await give(cookie, "goal", goalId, 3_000_001)).body).toMatchObject({ problems: ["room"] });
    expect((await send("DELETE", `/api/savings-movements/${b.b.id}`, undefined, cookie)).status).toBe(200);
    expect(await freeOf(cookie)).toBe(8_000_000);
  });

  it("to a pot and a bill: this cycle's amount grows, the usual one stays; Undo once", async () => {
    const { cookie } = await setUp();
    const pot = await addPot(cookie, 1_000_000);
    const bill = await addBill(cookie, 3_000_000, later(5));
    expect(await freeOf(cookie)).toBe(5_000_000);
    const p = await give(cookie, "pot", pot, 500_000);
    expect(p.body).toEqual({ ok: true, backMinor: 1_000_000, nowMinor: 1_500_000 });
    const k = await give(cookie, "commitment", bill, 700_000);
    expect(k.body).toEqual({ ok: true, backMinor: 3_000_000, nowMinor: 3_700_000 });
    const cur = await currentOf(cookie);
    expect(cur.pots).toMatchObject([{ amountMinor: 1_500_000, usualAmountMinor: 1_800_000 }]);
    expect(cur.commitments).toMatchObject([{ plannedMinor: 3_700_000 }]);
    expect(await freeOf(cookie)).toBe(3_800_000);
    for (const [to, targetId, sent] of [
      ["pot", pot, p],
      ["commitment", bill, k],
    ] as const) {
      const undo = { to, targetId, nowMinor: sent.body.nowMinor, backMinor: sent.body.backMinor };
      expect((await send("POST", "/api/free-money/undo", undo, cookie)).status).toBe(200);
      expect((await send("POST", "/api/free-money/undo", undo, cookie)).status).toBe(409);
    }
    expect(await freeOf(cookie)).toBe(5_000_000);
  });

  it("to a coming-up bill: kept for it, at most what is still to pay", async () => {
    const { cookie } = await setUp();
    const bill = await addBill(cookie, 3_000_000, later(20));
    expect((await give(cookie, "commitment", bill, 3_000_001)).body).toMatchObject({ problems: ["room"] });
    expect((await give(cookie, "commitment", bill, 1_000_000)).status).toBe(201);
    expect((await currentOf(cookie)).commitments).toMatchObject([
      { plannedMinor: 3_000_000, keptMinor: 1_000_000 },
    ]);
    expect(await freeOf(cookie)).toBe(8_000_000);
  });

  it("refuses more than is free, a stopped goal, another currency, and numbers that changed since", async () => {
    const { cookie, id: userId } = await setUp();
    const stopped = await addGoal(userId, 5_000_000, { stopped: 1 });
    const dollars = await addGoal(userId, 5_000_000, { currency: "USD" });
    expect((await give(cookie, "savings", null, 9_000_001)).body).toMatchObject({ problems: ["too_much"] });
    expect((await give(cookie, "savings", null, 0)).status).toBe(400);
    expect((await give(cookie, "goal", stopped, 1)).body).toMatchObject({ problems: ["room"] });
    expect((await give(cookie, "goal", dollars, 1)).body).toMatchObject({ problems: ["target"] });
    expect((await give(cookie, "pot", id(), 1)).body).toMatchObject({ problems: ["target"] });
    expect((await give(cookie, "savings", null, 1, { freeMinor: 1 })).status).toBe(409);
    expect(await freeOf(cookie)).toBe(9_000_000);
  });
});

describe("salary day: the leftover sent to things (step 3)", () => {
  const salaryDay = (more: Record<string, unknown>, close: Record<string, unknown> = {}) => ({
    cycleId: id(),
    incomeId: id(),
    salaryMinor: 25_000_000,
    receivedOn: today(),
    expectedSalaryOn: later(30),
    commitments: [],
    pots: [],
    close: {
      closeId: id(),
      leftoverIncomeId: id(),
      unpaid: [],
      inHandMinor: null,
      toSavingsMinor: 0,
      overspend: null,
      ...close,
    },
    ...more,
  });

  it("a bill, a pot and a goal each get their part; usual amounts keep what was typed; Undo takes it all back", async () => {
    const { cookie, id: userId, cycleId } = await setUp();
    const goalId = await addGoal(userId, 5_000_000);
    const pot = await addPot(cookie, 1_000_000);
    const [bill, template] = [id(), id()];
    const b = salaryDay(
      {
        commitments: [
          {
            id: bill,
            name: "Rent",
            plannedMinor: 3_000_000,
            extraMinor: 400_000,
            dueOn: later(5),
            recurringId: template,
            everyCycle: true,
          },
        ],
        pots: [{ id: pot, allocationId: id(), amountMinor: 1_800_000, extraMinor: 200_000 }],
        goalSends: [{ id: id(), goalId, amountMinor: 1_500_000 }],
      },
      { toSavingsMinor: 1_000_000 },
    );
    const res = await send("POST", "/api/salary-day", b, cookie);
    expect(res.status).toBe(201);
    const cur = await currentOf(cookie);
    expect(cur.commitments).toMatchObject([{ id: bill, plannedMinor: 3_400_000 }]);
    expect(cur.recurring).toMatchObject([{ id: template, usualAmountMinor: 3_000_000 }]);
    expect(cur.pots).toMatchObject([{ amountMinor: 2_000_000, usualAmountMinor: 1_800_000 }]);
    expect(cur.savings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "from_free", amountMinor: 1_500_000, goalId, cycleId: b.cycleId }),
      ]),
    );
    // Rs 250,000 + Rs 90,000 left, less 10,000 saved, 15,000 to the goal, 34,000 and 20,000 set aside.
    expect(await freeOf(cookie)).toBe(25_000_000 + 9_000_000 - 1_000_000 - 1_500_000 - 3_400_000 - 2_000_000);
    expect(cur.undoSalaryDay).toBe(true);
    expect((await send("POST", "/api/salary-day/undo", { cycleId: b.cycleId }, cookie)).status).toBe(200);
    const back = await currentOf(cookie);
    expect(back.cycle.id).toBe(cycleId);
    expect(back.savings).toEqual([]);
    expect(back.pots).toMatchObject([{ amountMinor: 1_000_000 }]);
    expect(await freeOf(cookie)).toBe(8_000_000);
  });

  it("refuses more than the leftover after savings, more than a goal needs, and a part for a coming-up bill", async () => {
    const { cookie, id: userId } = await setUp();
    const goalId = await addGoal(userId, 5_000_000);
    const problemsOf = async (b: unknown) => {
      const res = await send("POST", "/api/salary-day", b, cookie);
      expect(res.status).toBe(400);
      return (await res.json<{ problems: string[] }>()).problems;
    };
    const goalSend = (amountMinor: number) => ({ id: id(), goalId, amountMinor });
    expect(
      await problemsOf(salaryDay({ goalSends: [goalSend(1_000_001)] }, { toSavingsMinor: 8_000_000 })),
    ).toEqual(["close.sent"]);
    expect(await problemsOf(salaryDay({ goalSends: [goalSend(5_000_001)] }))).toEqual(["goal_send.0"]);
    expect(await problemsOf(salaryDay({ goalSends: [goalSend(1), goalSend(1)] }))).toEqual([
      "goal_send.twice",
    ]);
    const coming = { id: id(), name: "Rent", plannedMinor: 1_000, extraMinor: 1, dueOn: later(40) };
    expect(await problemsOf(salaryDay({ commitments: [coming] }))).toEqual(["commitment.0.extra"]);
  });
});

describe("money the places hold past what is counted, sent in one go (SAB-129)", () => {
  type WithIncomes = {
    incomes: { id: string; kind: string; amountMinor: number; note: string | null; placeId: string | null }[];
  };
  const incomesOf = async (cookie: string) =>
    ((await currentOf(cookie)) as unknown as WithIncomes).incomes.filter((i) => i.kind === "extra");

  it("to a goal: counted as extra income with it, free money ends at zero, one Undo takes both back", async () => {
    const { cookie, id: userId } = await setUp();
    const goalId = await addGoal(userId, 50_000_000);
    // Rs 90,000 free; Rs 100,000 sent, so Rs 10,000 of it was not entered.
    const a = await give(cookie, "goal", goalId, 10_000_000, { countMinor: 1_000_000 });
    expect(a.status).toBe(201);
    expect(await incomesOf(cookie)).toEqual([
      expect.objectContaining({
        id: a.b.id,
        amountMinor: 1_000_000,
        note: "Money not entered",
        placeId: null,
      }),
    ]);
    expect(await freeOf(cookie)).toBe(0);
    expect((await send("DELETE", `/api/savings-movements/${a.b.id}`, undefined, cookie)).status).toBe(200);
    expect(await incomesOf(cookie)).toEqual([]);
    expect(await freeOf(cookie)).toBe(9_000_000);
  });

  it("to a pot and a bill: Undo takes the counted money back too", async () => {
    const { cookie } = await setUp();
    const pot = await addPot(cookie, 1_000_000); // Rs 80,000 free
    const rent = await addBill(cookie, 1_000_000, later(5)); // Rs 70,000 free
    for (const [to, target] of [
      ["pot", pot],
      ["commitment", rent],
    ] as const) {
      const a = await give(cookie, to, target, 7_500_000, { countMinor: 500_000 });
      expect(a.status).toBe(201);
      expect(await freeOf(cookie)).toBe(0);
      const { nowMinor, backMinor } = a.body;
      const u = { to, targetId: target, id: a.b.id, nowMinor, backMinor };
      expect((await send("POST", "/api/free-money/undo", u, cookie)).status).toBe(200);
      expect(await incomesOf(cookie)).toEqual([]);
      expect(await freeOf(cookie)).toBe(7_000_000);
    }
  });

  it("counts exactly what free money lacks, or nothing is saved", async () => {
    const { cookie } = await setUp();
    expect((await give(cookie, "savings", null, 10_000_000, { countMinor: 999_900 })).status).toBe(400);
    expect((await give(cookie, "savings", null, 10_000_000, { countMinor: 1_000_100 })).status).toBe(409);
    expect((await give(cookie, "savings", null, 5_000_000, { countMinor: 100 })).status).toBe(409);
    expect((await give(cookie, "savings", null, 10_000_000, { countMinor: -1 })).status).toBe(400);
    expect(await incomesOf(cookie)).toEqual([]);
    expect(await freeOf(cookie)).toBe(9_000_000);
  });

  it("the same send twice counts once; counted money made a real income stays on Undo", async () => {
    const { cookie } = await setUp();
    const a = await give(cookie, "savings", null, 10_000_000, { countMinor: 1_000_000 });
    expect((await send("POST", "/api/free-money", a.b, cookie)).status).toBe(400);
    expect(await incomesOf(cookie)).toHaveLength(1);
    const real = {
      kind: "extra",
      amountMinor: 1_000_000,
      toSavingsMinor: 0,
      currency: "LKR",
      note: "Refund",
    };
    expect((await send("PATCH", `/api/incomes/${a.b.id}`, real, cookie)).status).toBe(200);
    expect((await send("DELETE", `/api/savings-movements/${a.b.id}`, undefined, cookie)).status).toBe(200);
    expect(await incomesOf(cookie)).toEqual([expect.objectContaining({ note: "Refund" })]);
  });

  it("an income entered later that is the money counted already never counts twice", async () => {
    const { cookie } = await setUp();
    const a = await give(cookie, "savings", null, 10_000_000, { countMinor: 1_000_000 });
    const enter = (amountMinor: number, note: string, counted: boolean) =>
      send(
        "POST",
        "/api/incomes",
        { id: crypto.randomUUID(), kind: "extra", amountMinor, toSavingsMinor: 0, note, counted },
        cookie,
      );
    expect((await enter(400_000, "Refund", true)).status).toBe(201);
    expect(await freeOf(cookie)).toBe(0);
    expect((await incomesOf(cookie)).map((i) => [i.note, i.amountMinor]).sort()).toEqual([
      ["Money not entered", 600_000],
      ["Refund", 400_000],
    ]);
    // More than what is left of it: the rest is new.
    expect((await enter(700_000, "Bonus", true)).status).toBe(201);
    expect(await freeOf(cookie)).toBe(100_000);
    expect((await incomesOf(cookie)).map((i) => i.note).sort()).toEqual(["Bonus", "Refund"]);
    // Not that money: it is all new.
    expect((await enter(50_000, "Gift", false)).status).toBe(201);
    expect(await freeOf(cookie)).toBe(150_000);
    // Undo of the send leaves the real incomes.
    expect((await send("DELETE", `/api/savings-movements/${a.b.id}`, undefined, cookie)).status).toBe(200);
    expect((await incomesOf(cookie)).map((i) => i.note).sort()).toEqual(["Bonus", "Gift", "Refund"]);
  });
});
