import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, suggestSalaryDay, todayIn } from "../../src/money";
import { call, signIn } from "./helpers";

// Savings goals (ticket SAB-68, spec 5): add with a first share, change, stop, delete, salary day's shares.

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());
const id = () => crypto.randomUUID();
const later = (days: number) => addDays(today(), days);

interface Goal {
  id: string;
  name: string;
  currency: string;
  targetMinor: number;
  byOn: string;
  startMinor: number;
  stopped: boolean;
  movedMinor: number;
  shareCount: number;
  shares: { id: string; cycleId: string; plannedMinor: number; state: string; coveredMinor: number }[];
}

interface Current {
  cycle: { id: string };
  goals: Goal[];
  commitments: {
    id: string;
    name: string;
    kind: string;
    goalId: string | null;
    plannedMinor: number;
    dueOn: string;
  }[];
}

const send = (method: string, path: string, body: unknown, cookie: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);
const currentOf = async (cookie: string) => (await call("/api/current", {}, cookie)).json<Current>();

/** A fresh user with first use done 20 days ago: Rs 90,000 held, Rs 50,000 in savings. */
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
      commitments: [],
      pots: [],
    },
    u.cookie,
  );
  expect(res.status).toBe(201);
  await env.DB.prepare("update cycle set started_on = ? where id = ?").bind(later(-20), cycleId).run();
  const put = await send(
    "POST",
    "/api/savings-movements",
    { id: id(), kind: "put_in", amountMinor: 5_000_000 },
    u.cookie,
  );
  expect(put.status).toBe(201);
  return { ...u, cycleId };
}

const japan = (more: Record<string, unknown> = {}) => ({
  id: id(),
  name: "Trip to Japan",
  targetMinor: 60_000_000,
  byOn: later(200),
  ...more,
});

describe("adding a savings goal (spec 5)", () => {
  it("saves the goal and sets its first share aside at once, due today, as a savings set-aside", async () => {
    const { cookie } = await setUp();
    const goal = japan({ startMinor: 1_000_000 });
    const shareId = id();
    const res = await send(
      "POST",
      "/api/savings-goals",
      { ...goal, share: { id: shareId, plannedMinor: 800_000 } },
      cookie,
    );
    expect(res.status).toBe(201);
    const now = await currentOf(cookie);
    expect(now.goals).toMatchObject([
      {
        id: goal.id,
        name: "Trip to Japan",
        currency: "LKR",
        targetMinor: 60_000_000,
        startMinor: 1_000_000,
        stopped: false,
        movedMinor: 0,
        shareCount: 1,
      },
    ]);
    expect(now.commitments.find((k) => k.id === shareId)).toMatchObject({
      name: "Trip to Japan",
      kind: "savings",
      goalId: goal.id,
      plannedMinor: 800_000,
      dueOn: today(),
    });
  });

  it("a first share of 0 starts on the next salary day: no share now", async () => {
    const { cookie } = await setUp();
    const goal = japan();
    expect(
      (await send("POST", "/api/savings-goals", { ...goal, share: { id: id(), plannedMinor: 0 } }, cookie))
        .status,
    ).toBe(201);
    const now = await currentOf(cookie);
    expect(now.goals[0]?.shareCount).toBe(0);
    expect(now.commitments.filter((k) => k.goalId)).toEqual([]);
  });

  it("refuses a past by date, a target of 0, already saved past the savings total and a share past the target", async () => {
    const { cookie } = await setUp();
    const res = await send(
      "POST",
      "/api/savings-goals",
      { ...japan({ byOn: today(), targetMinor: 0 }), startMinor: 5_000_001 },
      cookie,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ problems: ["target", "by_on", "start"] });
    const share = await send(
      "POST",
      "/api/savings-goals",
      { ...japan({ targetMinor: 100_000 }), share: { id: id(), plannedMinor: 100_001 } },
      cookie,
    );
    expect(await share.json()).toMatchObject({ problems: ["share"] });
  });

  it("already saved may be all of today's savings; keeps at most 20 goals (SAB-72: one batch read)", async () => {
    const { cookie } = await setUp();
    const all = await send("POST", "/api/savings-goals", { ...japan(), startMinor: 5_000_000 }, cookie);
    expect(all.status).toBe(201);
    for (let n = 1; n < 20; n++) {
      expect((await send("POST", "/api/savings-goals", japan({ name: `Goal ${n}` }), cookie)).status).toBe(
        201,
      );
    }
    const more = await send("POST", "/api/savings-goals", japan({ name: "One more" }), cookie);
    expect(more.status).toBe(409);
    expect(await more.json()).toMatchObject({ error: "too_many" });
  });
});

describe("changing, stopping and deleting a goal (spec 5)", () => {
  it("changes the target and date and stops it; its currency stays", async () => {
    const { cookie } = await setUp();
    const goal = japan();
    await send("POST", "/api/savings-goals", goal, cookie);
    const res = await send(
      "PATCH",
      `/api/savings-goals/${goal.id}`,
      { targetMinor: 30_000_000, byOn: later(100), stopped: true, currency: "USD" },
      cookie,
    );
    expect(res.status).toBe(200);
    expect((await currentOf(cookie)).goals[0]).toMatchObject({
      targetMinor: 30_000_000,
      byOn: later(100),
      stopped: true,
      currency: "LKR",
    });
  });

  it("a stopped goal stays stopped when only its name changes; already saved stays within savings (SAB-72)", async () => {
    const { cookie } = await setUp();
    const goal = japan({ startMinor: 1_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    await send("PATCH", `/api/savings-goals/${goal.id}`, { stopped: true }, cookie);
    expect((await send("PATCH", `/api/savings-goals/${goal.id}`, { name: "Japan" }, cookie)).status).toBe(
      200,
    );
    expect((await currentOf(cookie)).goals[0]).toMatchObject({ name: "Japan", stopped: true });
    const over = await send("PATCH", `/api/savings-goals/${goal.id}`, { startMinor: 5_000_001 }, cookie);
    expect(await over.json()).toMatchObject({ problems: ["start"] });
    expect((await send("PATCH", `/api/savings-goals/${id()}`, { name: "x" }, cookie)).status).toBe(404);
  });

  it("deletes a goal and this cycle's share while nothing was moved; not after a move", async () => {
    const { cookie } = await setUp();
    const goal = japan();
    const shareId = id();
    await send(
      "POST",
      "/api/savings-goals",
      { ...goal, share: { id: shareId, plannedMinor: 500_000 } },
      cookie,
    );
    const other = japan();
    const otherShare = id();
    await send(
      "POST",
      "/api/savings-goals",
      { ...other, share: { id: otherShare, plannedMinor: 500_000 } },
      cookie,
    );
    expect((await send("DELETE", `/api/savings-goals/${goal.id}`, undefined, cookie)).status).toBe(200);
    let now = await currentOf(cookie);
    expect(now.goals.map((g) => g.id)).toEqual([other.id]);
    expect(now.commitments.some((k) => k.id === shareId)).toBe(false);

    const moved = await send(
      "POST",
      `/api/commitments/${otherShare}/payments`,
      { id: id(), amountMinor: 200_000, paidOn: today(), currency: "LKR" },
      cookie,
    );
    expect(moved.status).toBe(201);
    now = await currentOf(cookie);
    expect(now.goals[0]).toMatchObject({ movedMinor: 200_000 });
    const res = await send("DELETE", `/api/savings-goals/${other.id}`, undefined, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "moved" });
  });

  it("a goal share stays Savings and never repeats Every cycle", async () => {
    const { cookie } = await setUp();
    const shareId = id();
    await send(
      "POST",
      "/api/savings-goals",
      { ...japan(), share: { id: shareId, plannedMinor: 500_000 } },
      cookie,
    );
    expect((await send("PATCH", `/api/commitments/${shareId}`, { kind: "bill" }, cookie)).status).toBe(400);
    expect(
      (await send("PATCH", `/api/commitments/${shareId}`, { everyCycle: true, recurringId: id() }, cookie))
        .status,
    ).toBe(400);
    expect(
      (await send("PATCH", `/api/commitments/${shareId}`, { plannedMinor: 400_000 }, cookie)).status,
    ).toBe(200);
  });
});

describe("salary day fills each goal's share (spec 6 step 4)", () => {
  const salaryDay = (commitments: unknown[]) => ({
    cycleId: id(),
    incomeId: id(),
    salaryMinor: 25_000_000,
    receivedOn: today(),
    expectedSalaryOn: later(30),
    commitments,
    pots: [],
    close: {
      closeId: id(),
      leftoverIncomeId: id(),
      unpaid: [],
      inHandMinor: null,
      toSavingsMinor: 0,
      overspend: null,
    },
  });

  it("saves a share linked to its goal, never Every cycle; refuses another user's or a stopped goal", async () => {
    const { cookie } = await setUp();
    const goal = japan();
    await send("POST", "/api/savings-goals", goal, cookie);
    const share = (more: Record<string, unknown> = {}) => ({
      id: id(),
      kind: "savings",
      goalId: goal.id,
      name: "Trip to Japan",
      plannedMinor: 8_571_500,
      dueOn: today(),
      ...more,
    });
    const bad = await send(
      "POST",
      "/api/salary-day",
      salaryDay([share({ everyCycle: true }), share({ goalId: id() }), share({ kind: "bill" })]),
      cookie,
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({
      problems: expect.arrayContaining(["commitment.0.goal", "commitment.1.goal", "commitment.2.goal"]),
    });

    const good = share();
    const res = await send("POST", "/api/salary-day", salaryDay([good]), cookie);
    expect(res.status).toBe(201);
    const now = await currentOf(cookie);
    expect(now.commitments.find((k) => k.id === good.id)).toMatchObject({ goalId: goal.id, kind: "savings" });
    expect(now.goals[0]?.shareCount).toBe(1);
  });

  it("changing a goal does not take Undo salary day away", async () => {
    const { cookie } = await setUp();
    const goal = japan();
    await send("POST", "/api/savings-goals", goal, cookie);
    const body = salaryDay([]);
    expect((await send("POST", "/api/salary-day", body, cookie)).status).toBe(201);
    await send("PATCH", `/api/savings-goals/${goal.id}`, { name: "Japan" }, cookie);
    const undo = await send("POST", "/api/salary-day/undo", { cycleId: body.cycleId }, cookie);
    expect(undo.status).toBe(200);
  });
});

// SAB-69 · Take out of savings from a goal (SAB-67 pick 9).
describe("taking out of savings from a goal (spec 5)", () => {
  interface Line {
    id: string;
    kind: string;
    amountMinor: number;
    goalId?: string;
  }
  const takeOut = (body: Record<string, unknown>, cookie: string) =>
    send("POST", "/api/savings-movements", { id: id(), kind: "take_out", ...body }, cookie);
  const linesOf = async (cookie: string) =>
    (await (await call("/api/current", {}, cookie)).json<{ savings: Line[] }>()).savings;

  it("names the goal, up to what is saved toward it; its Undo puts it back", async () => {
    const { cookie } = await setUp();
    const goal = japan({ startMinor: 1_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    const tooMuch = await takeOut({ amountMinor: 1_000_001, goalId: goal.id }, cookie);
    expect(tooMuch.status).toBe(400);
    expect(await tooMuch.json()).toEqual({ error: "invalid", problems: ["goal_too_much"] });

    const moveId = id();
    const res = await send(
      "POST",
      "/api/savings-movements",
      { id: moveId, kind: "take_out", amountMinor: 400_000, goalId: goal.id },
      cookie,
    );
    expect(res.status).toBe(201);
    expect((await linesOf(cookie)).find((l) => l.id === moveId)).toMatchObject({
      kind: "take_out",
      amountMinor: -400_000,
      goalId: goal.id,
    });
    // Only Rs 6,000 is left saved toward it now.
    const again = await takeOut({ amountMinor: 600_001, goalId: goal.id }, cookie);
    expect(await again.json()).toEqual({ error: "invalid", problems: ["goal_too_much"] });

    // Undo: the take-out goes, so Rs 10,000 can come out of it again.
    expect((await send("DELETE", `/api/savings-movements/${moveId}`, undefined, cookie)).status).toBe(200);
    expect((await takeOut({ amountMinor: 1_000_000, goalId: goal.id }, cookie)).status).toBe(201);
  });

  it("a goal's share moves count toward what can come out of it", async () => {
    const { cookie } = await setUp();
    const goal = japan();
    const shareId = id();
    await send(
      "POST",
      "/api/savings-goals",
      { ...goal, share: { id: shareId, plannedMinor: 500_000 } },
      cookie,
    );
    expect((await takeOut({ amountMinor: 1, goalId: goal.id }, cookie)).status).toBe(400);
    await send(
      "POST",
      `/api/commitments/${shareId}/payments`,
      { id: id(), amountMinor: 300_000, paidOn: today(), currency: "LKR" },
      cookie,
    );
    expect((await takeOut({ amountMinor: 300_000, goalId: goal.id }, cookie)).status).toBe(201);
  });

  it("never names an unknown goal, another user's goal, or a Put in", async () => {
    const { cookie } = await setUp();
    expect(await (await takeOut({ amountMinor: 1, goalId: id() }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["goal"],
    });
    // Another user's goal, saved straight into the table.
    const other = await signIn("demo");
    const theirs = id();
    const at = Date.now();
    await env.DB.prepare(
      `insert into savings_goal (id, user_id, name, currency, target_minor, by_on, start_minor, stopped, created_at, updated_at)
       values (?, ?, 'Theirs', 'LKR', 100000, ?, 100000, 0, ?, ?)`,
    )
      .bind(theirs, other.id, later(100), at, at)
      .run();
    expect(await (await takeOut({ amountMinor: 1, goalId: theirs }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["goal"],
    });
    await env.DB.prepare("delete from savings_goal where id = ?").bind(theirs).run();

    const goal = japan({ startMinor: 1_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    const put = await send(
      "POST",
      "/api/savings-movements",
      { id: id(), kind: "put_in", amountMinor: 1, goalId: goal.id },
      cookie,
    );
    expect(await put.json()).toEqual({ error: "invalid", problems: ["goal"] });
  });

  it("a goal with a take-out from it can't be deleted, nor its already saved go below what came out", async () => {
    const { cookie } = await setUp();
    const goal = japan({ startMinor: 1_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    expect((await takeOut({ amountMinor: 700_000, goalId: goal.id }, cookie)).status).toBe(201);
    const del = await send("DELETE", `/api/savings-goals/${goal.id}`, undefined, cookie);
    expect(del.status).toBe(409);
    const lower = await send("PATCH", `/api/savings-goals/${goal.id}`, { startMinor: 600_000 }, cookie);
    expect(await lower.json()).toEqual({ error: "invalid", problems: ["start"] });
    expect(
      (await send("PATCH", `/api/savings-goals/${goal.id}`, { startMinor: 700_000 }, cookie)).status,
    ).toBe(200);
  });
});

// SAB-79 · Spend from a savings goal (decided in SAB-75).
describe("spending from a goal (spec 5)", () => {
  interface Line {
    id: string;
    kind: string;
    amountMinor: number;
    currency: string;
    goalId?: string;
    note?: string;
  }
  interface Now {
    savings: Line[];
    places: { id: string; movedMinor: number }[];
  }
  const spend = (body: Record<string, unknown>, cookie: string) =>
    send(
      "POST",
      "/api/savings-movements",
      { id: id(), kind: "goal_spend", note: "Flights", ...body },
      cookie,
    );
  const nowOf = async (cookie: string) => (await call("/api/current", {}, cookie)).json<Now>();

  it("comes straight out of savings with its goal and note, up to what is left; its Undo puts it back", async () => {
    const { cookie } = await setUp();
    const goal = japan({ startMinor: 3_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    const tooMuch = await spend({ amountMinor: 3_000_001, goalId: goal.id }, cookie);
    expect(await tooMuch.json()).toEqual({ error: "invalid", problems: ["goal_too_much"] });

    const moveId = id();
    const res = await send(
      "POST",
      "/api/savings-movements",
      { id: moveId, kind: "goal_spend", amountMinor: 2_500_000, goalId: goal.id, note: "  Flights " },
      cookie,
    );
    expect(res.status).toBe(201);
    const line = (await nowOf(cookie)).savings.find((l) => l.id === moveId);
    expect(line).toEqual(
      expect.objectContaining({
        kind: "goal_spend",
        amountMinor: -2_500_000,
        currency: "LKR",
        goalId: goal.id,
        note: "Flights",
      }),
    );
    // Rs 5,000 left in it: spends and take-outs both stop there.
    expect(await (await spend({ amountMinor: 500_001, goalId: goal.id }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["goal_too_much"],
    });
    const takeOut = await send(
      "POST",
      "/api/savings-movements",
      { id: id(), kind: "take_out", amountMinor: 500_001, goalId: goal.id },
      cookie,
    );
    expect(await takeOut.json()).toEqual({ error: "invalid", problems: ["goal_too_much"] });

    expect((await send("DELETE", `/api/savings-movements/${moveId}`, undefined, cookie)).status).toBe(200);
    expect((await spend({ amountMinor: 3_000_000, goalId: goal.id }, cookie)).status).toBe(201);
  });

  it("needs a note, its goal and no more than the savings total; it is in the goal's currency", async () => {
    const { cookie } = await setUp();
    const goal = japan({ startMinor: 1_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    expect(await (await spend({ amountMinor: 100, goalId: goal.id, note: " " }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["note"],
    });
    expect(await (await spend({ amountMinor: 100 }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["goal"],
    });
    expect(await (await spend({ amountMinor: 100, goalId: id() }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["goal"],
    });
    // The currency sent is ignored: the goal's is used.
    const ok = await spend({ amountMinor: 100, goalId: goal.id, currency: "USD" }, cookie);
    expect(ok.status).toBe(201);
    // A plain take-out can't take the goal's money any more (SAB-134).
    const plain = { id: id(), kind: "take_out", amountMinor: 4_500_000 };
    expect(await (await send("POST", "/api/savings-movements", plain, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["in_goals"],
    });
    // One saved before that: savings are below what is left in it, and the savings total is the limit.
    await oldTakeOut(4_500_000, cookie);
    expect(await (await spend({ amountMinor: 600_000, goalId: goal.id }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["too_much"],
    });
  });

  it("never spends from another user's goal", async () => {
    const { cookie } = await setUp();
    const other = await signIn("demo");
    const theirs = id();
    const at = Date.now();
    await env.DB.prepare(
      `insert into savings_goal (id, user_id, name, currency, target_minor, by_on, start_minor, stopped, created_at, updated_at)
       values (?, ?, 'Theirs', 'LKR', 100000, ?, 100000, 0, ?, ?)`,
    )
      .bind(theirs, other.id, later(100), at, at)
      .run();
    expect(await (await spend({ amountMinor: 1, goalId: theirs }, cookie)).json()).toEqual({
      error: "invalid",
      problems: ["goal"],
    });
    await env.DB.prepare("delete from savings_goal where id = ?").bind(theirs).run();
  });

  it("leaves the place it was paid from, not free money; the goal stays saved", async () => {
    const { cookie } = await setUp();
    const placeId = id();
    const place = await send(
      "POST",
      "/api/places",
      { id: placeId, name: "Savings account", kind: "kept", balance: { id: id(), amountMinor: 5_000_000 } },
      cookie,
    );
    expect(place.status).toBe(201);
    const goal = japan({ startMinor: 2_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    const before = await call("/api/current", {}, cookie).then((r) => r.json<Record<string, unknown>>());
    expect((await spend({ amountMinor: 1_200_000, goalId: goal.id, placeId }, cookie)).status).toBe(201);
    const after = await call("/api/current", {}, cookie).then((r) => r.json<Record<string, unknown>>());
    const moved = (n: Record<string, unknown>) =>
      (n.places as { id: string; movedMinor: number }[]).find((p) => p.id === placeId)?.movedMinor;
    expect(Number(moved(after)) - Number(moved(before))).toBe(-1_200_000);
    // Free money's entries are the same: no take-out, income or spend came from it.
    for (const k of ["incomes", "spends", "commitments"]) expect(after[k]).toEqual(before[k]);
    const g = (after.goals as Goal[]).find((x) => x.id === goal.id);
    expect(g?.startMinor).toBe(2_000_000);
  });

  it("a goal spent from can't be deleted, nor its already saved go below what was spent", async () => {
    const { cookie } = await setUp();
    const goal = japan({ startMinor: 1_000_000 });
    await send("POST", "/api/savings-goals", goal, cookie);
    expect((await spend({ amountMinor: 700_000, goalId: goal.id }, cookie)).status).toBe(201);
    expect((await send("DELETE", `/api/savings-goals/${goal.id}`, undefined, cookie)).status).toBe(409);
    const lower = await send("PATCH", `/api/savings-goals/${goal.id}`, { startMinor: 600_000 }, cookie);
    expect(await lower.json()).toEqual({ error: "invalid", problems: ["start"] });
    expect(
      (await send("PATCH", `/api/savings-goals/${goal.id}`, { startMinor: 700_000 }, cookie)).status,
    ).toBe(200);
  });
});

/** A take-out "not from a goal" past what is in no goal, as saved before SAB-134: the app refuses it now. */
async function oldTakeOut(amountMinor: number, cookie: string) {
  const { cycle } = await (await call("/api/current", {}, cookie)).json<{ cycle: { id: string } }>();
  const at = Date.now();
  await env.DB.prepare(
    `insert into savings_movement (id, user_id, cycle_id, currency, amount_minor, kind, moved_on, created_at, updated_at)
      select ?1, user_id, id, 'LKR', ?2, 'take_out', ?3, ?4, ?4 from cycle where id = ?5`,
  )
    .bind(id(), -amountMinor, today(), at, cycle.id)
    .run();
}

describe("a goal that shows more than savings hold (SAB-133)", () => {
  interface Lowered {
    goals: (Goal & { lowered: { id: string; amountMinor: number; on: string }[] })[];
  }
  const goalsOf = async (cookie: string) =>
    (await (await call("/api/current", {}, cookie)).json<Lowered>()).goals;

  /** Rs 50,000 in savings, a Laptop goal holding `startMinor` of it, then Rs 20,000 out "not from a goal" (before SAB-134). */
  async function wrong(startMinor = 5_000_000) {
    const u = await setUp();
    const laptop = japan({ name: "Laptop", startMinor });
    expect((await send("POST", "/api/savings-goals", laptop, u.cookie)).status).toBe(201);
    await oldTakeOut(2_000_000, u.cookie);
    return { ...u, laptop };
  }
  const lower = (goalId: string, amountMinor: number, cookie: string, rowId = id()) =>
    send("POST", `/api/savings-goals/${goalId}/lowered`, { id: rowId, amountMinor }, cookie);

  it("lowers it by what is not there, with a dated line; Undo puts it back", async () => {
    const { cookie, laptop } = await wrong();
    const row = id();
    expect((await lower(laptop.id, 2_000_000, cookie, row)).status).toBe(201);
    expect(await goalsOf(cookie)).toMatchObject([
      { startMinor: 5_000_000, movedMinor: 0, lowered: [{ id: row, amountMinor: 2_000_000, on: today() }] },
    ]);
    // Right now: nothing more to lower.
    expect((await lower(laptop.id, 1, cookie)).status).toBe(400);
    expect((await send("DELETE", `/api/goal-lowered/${row}`, undefined, cookie)).status).toBe(200);
    expect((await goalsOf(cookie))[0]?.lowered).toEqual([]);
    expect((await send("DELETE", `/api/goal-lowered/${row}`, undefined, cookie)).status).toBe(404);
  });

  it("never by more than is not there, and never a goal that is right", async () => {
    const { cookie, laptop } = await wrong();
    expect((await lower(laptop.id, 2_000_001, cookie)).status).toBe(400);
    expect((await lower(laptop.id, 0, cookie)).status).toBe(400);
    expect((await lower(id(), 1, cookie)).status).toBe(404);
    const right = await wrong(3_000_000);
    expect((await lower(right.laptop.id, 1, right.cookie)).status).toBe(400);
    expect((await goalsOf(right.cookie))[0]?.lowered).toEqual([]);
  });

  it("counts every goal of the currency, stopped ones too", async () => {
    const { cookie } = await setUp();
    const laptop = japan({ name: "Laptop", startMinor: 4_000_000 });
    expect((await send("POST", "/api/savings-goals", laptop, cookie)).status).toBe(201);
    const more = { id: id(), kind: "put_in", amountMinor: 1_000_000 };
    expect((await send("POST", "/api/savings-movements", more, cookie)).status).toBe(201);
    const trip = japan({ startMinor: 2_000_000 });
    expect((await send("POST", "/api/savings-goals", trip, cookie)).status).toBe(201);
    expect((await send("PATCH", `/api/savings-goals/${trip.id}`, { stopped: true }, cookie)).status).toBe(
      200,
    );
    // Rs 30,000 held, the Laptop shows Rs 40,000; a stopped Trip holds Rs 20,000 more.
    await oldTakeOut(3_000_000, cookie);
    expect((await lower(laptop.id, 3_000_001, cookie)).status).toBe(400);
    // At most what is left in the goal itself.
    expect((await lower(trip.id, 2_000_001, cookie)).status).toBe(400);
    expect((await lower(trip.id, 2_000_000, cookie)).status).toBe(201);
    expect((await lower(laptop.id, 1_000_001, cookie)).status).toBe(400);
    expect((await lower(laptop.id, 1_000_000, cookie)).status).toBe(201);
  });

  it("the lowered money can't be taken out of the goal again", async () => {
    const { cookie, laptop } = await wrong();
    expect((await lower(laptop.id, 2_000_000, cookie)).status).toBe(201);
    const out = (amountMinor: number) =>
      send(
        "POST",
        "/api/savings-movements",
        { id: id(), kind: "take_out", amountMinor, goalId: laptop.id },
        cookie,
      );
    expect((await out(3_000_001)).status).toBe(400);
    expect((await out(3_000_000)).status).toBe(201);
    // Already saved can't go below what was lowered and taken out.
    const start = (startMinor: number) =>
      send("PATCH", `/api/savings-goals/${laptop.id}`, { startMinor }, cookie);
    expect((await start(4_999_999)).status).toBe(400);
  });

  it("deleting the goal deletes its lines", async () => {
    const { cookie, laptop, id: userId } = await wrong();
    expect((await lower(laptop.id, 2_000_000, cookie)).status).toBe(201);
    expect((await send("DELETE", `/api/savings-goals/${laptop.id}`, undefined, cookie)).status).toBe(200);
    const left = await env.DB.prepare("select count(*) as n from goal_lowered where user_id = ?")
      .bind(userId)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});

describe("taking savings asks which goal it comes from (SAB-134)", () => {
  interface Now {
    goals: (Goal & { lowered: { id: string; amountMinor: number; on: string }[] })[];
    savings: { id: string; kind: string; amountMinor: number; goalId?: string }[];
  }
  const nowOf = async (cookie: string) => (await call("/api/current", {}, cookie)).json<Now>();
  const problemsOf = async (res: Response) =>
    res.status === 400 ? (await res.json<{ problems: string[] }>()).problems : res.status;

  /** Rs 50,000 in savings: Laptop Rs 30,000, Car Rs 10,000, so Rs 10,000 in no goal. */
  async function goals() {
    const u = await setUp();
    const laptop = japan({ name: "Laptop", startMinor: 3_000_000 });
    const car = japan({ name: "Car", startMinor: 1_000_000 });
    expect((await send("POST", "/api/savings-goals", laptop, u.cookie)).status).toBe(201);
    expect((await send("POST", "/api/savings-goals", car, u.cookie)).status).toBe(201);
    return { ...u, laptop, car };
  }
  const out = (body: object, cookie: string) =>
    send("POST", "/api/savings-movements", { id: id(), kind: "take_out", ...body }, cookie);

  it("a take-out: free up to what is in no goal, past it the goal goes down by the rest; one Undo", async () => {
    const { cookie, laptop, car } = await goals();
    expect(await problemsOf(await out({ amountMinor: 1_000_001 }, cookie))).toEqual(["in_goals"]);
    const rest = (goalId: string, amountMinor: number) => ({ fromGoal: { goalId, amountMinor } });
    expect(
      await problemsOf(await out({ amountMinor: 3_000_000, ...rest(laptop.id, 1_999_999) }, cookie)),
    ).toEqual(["in_goals"]);
    expect(
      await problemsOf(await out({ amountMinor: 3_000_000, ...rest(car.id, 2_000_000) }, cookie)),
    ).toEqual(["goal_too_much"]);
    expect(await problemsOf(await out({ amountMinor: 3_000_000, ...rest(id(), 2_000_000) }, cookie))).toEqual(
      ["goal"],
    );
    expect((await nowOf(cookie)).goals.flatMap((g) => g.lowered)).toEqual([]);

    const move = id();
    const ok = await out({ id: move, amountMinor: 3_000_000, ...rest(laptop.id, 2_000_000) }, cookie);
    expect(ok.status).toBe(201);
    const after = await nowOf(cookie);
    expect(after.goals.find((g) => g.id === laptop.id)?.lowered).toEqual([
      { id: move, goalId: laptop.id, amountMinor: 2_000_000, on: today() },
    ]);
    expect(after.savings.find((l) => l.id === move)).toMatchObject({
      kind: "take_out",
      amountMinor: -3_000_000,
    });
    // Nothing is in no goal now.
    expect(await problemsOf(await out({ amountMinor: 1 }, cookie))).toEqual(["in_goals"]);
    // The goal's part never goes back alone, only with the take-out.
    expect((await send("DELETE", `/api/goal-lowered/${move}`, undefined, cookie)).status).toBe(404);
    expect((await nowOf(cookie)).goals.flatMap((g) => g.lowered)).toHaveLength(1);
    expect((await send("DELETE", `/api/savings-movements/${move}`, undefined, cookie)).status).toBe(200);
    expect((await nowOf(cookie)).goals.flatMap((g) => g.lowered)).toEqual([]);
    expect((await out({ amountMinor: 1_000_000 }, cookie)).status).toBe(201);
  });

  it("a take-out all of which is the goal's is a take-out from that goal, not a lowering", async () => {
    const { cookie, laptop } = await goals();
    const move = id();
    const from = { goalId: laptop.id, amountMinor: 2_500_000 };
    expect((await out({ id: move, amountMinor: 2_500_000, fromGoal: from }, cookie)).status).toBe(201);
    const after = await nowOf(cookie);
    expect(after.savings.find((l) => l.id === move)?.goalId).toBe(laptop.id);
    expect(after.goals.flatMap((g) => g.lowered)).toEqual([]);
  });

  it("savings gone (SAB-136): the same goal rules, only ever lowering the goal; one Undo", async () => {
    const { cookie, laptop } = await goals();
    const gone = (body: object) => out({ kind: "gone", ...body }, cookie);
    expect(await problemsOf(await gone({ amountMinor: 5_000_001 }))).toEqual(["too_much"]);
    expect(await problemsOf(await gone({ amountMinor: 1_000_001 }))).toEqual(["in_goals"]);
    expect(await problemsOf(await gone({ amountMinor: 1_000_000, goalId: laptop.id }))).toEqual(["goal"]);
    const move = id();
    const fromGoal = { goalId: laptop.id, amountMinor: 2_500_000 };
    expect((await gone({ id: move, amountMinor: 2_500_000, fromGoal })).status).toBe(201);
    const after = await nowOf(cookie);
    // All of it was the goal's: still a lowering, no take-out from the goal.
    const line = after.savings.find((l) => l.id === move);
    expect(line).toMatchObject({ kind: "gone", amountMinor: -2_500_000 });
    expect(line?.goalId).toBeUndefined();
    expect(after.goals.find((g) => g.id === laptop.id)?.lowered).toMatchObject([
      { id: move, amountMinor: 2_500_000 },
    ]);
    expect((await send("DELETE", `/api/goal-lowered/${move}`, undefined, cookie)).status).toBe(404);
    expect((await send("DELETE", `/api/savings-movements/${move}`, undefined, cookie)).status).toBe(200);
    const back = await nowOf(cookie);
    expect(back.goals.flatMap((g) => g.lowered)).toEqual([]);
    expect(back.savings.some((l) => l.id === move)).toBe(false);
  });

  it("never lowers another user's goal", async () => {
    const { cookie } = await goals();
    const other = await signIn("demo");
    const theirs = id();
    const at = Date.now();
    await env.DB.prepare(
      `insert into savings_goal (id, user_id, name, currency, target_minor, by_on, start_minor, stopped, created_at, updated_at)
        values (?, ?, 'Theirs', 'LKR', 9000000, ?, 5000000, 0, ?, ?)`,
    )
      .bind(theirs, other.id, later(100), at, at)
      .run();
    const from = { goalId: theirs, amountMinor: 1_000_000 };
    expect(await problemsOf(await out({ amountMinor: 2_000_000, fromGoal: from }, cookie))).toEqual(["goal"]);
  });

  it("a prepayment: past what is in no goal it needs a goal; its Undo gives the goal its part back", async () => {
    const { cookie, laptop } = await goals();
    const body = {
      id: id(),
      movementId: id(),
      commitmentId: id(),
      name: "Gym",
      totalMinor: 3_000_000,
      paybackMinor: 500_000,
    };
    expect(await problemsOf(await send("POST", "/api/prepayments", body, cookie))).toEqual(["in_goals"]);
    const fromGoal = { goalId: laptop.id, amountMinor: 2_000_000 };
    expect((await send("POST", "/api/prepayments", { ...body, fromGoal }, cookie)).status).toBe(201);
    expect((await nowOf(cookie)).goals.flatMap((g) => g.lowered)).toMatchObject([
      { id: body.movementId, goalId: laptop.id, amountMinor: 2_000_000 },
    ]);
    expect((await send("DELETE", `/api/prepayments/${body.id}`, undefined, cookie)).status).toBe(200);
    const after = await nowOf(cookie);
    expect(after.goals.flatMap((g) => g.lowered)).toEqual([]);
    expect(after.savings.filter((l) => l.amountMinor < 0)).toEqual([]);
  });

  it("Pay extra on a plan from savings: the same; from free money no goal is asked for", async () => {
    const { cookie, laptop } = await goals();
    const plan = {
      id: id(),
      commitmentId: id(),
      name: "Phone",
      priceMinor: 12_000_000,
      paymentCount: 12,
      paymentMinor: 1_000_000,
      firstPaymentOn: later(60),
    };
    const made = await send("POST", "/api/plans", plan, cookie);
    expect(made.status).toBe(201);
    const extra = (body: object) =>
      send("POST", `/api/plans/${plan.id}/extra`, { id: id(), ...body }, cookie);
    const over = { from: "savings", amountMinor: 3_000_000 };
    expect(await problemsOf(await extra(over))).toEqual(["in_goals"]);
    expect((await extra({ from: "free", amountMinor: 3_000_000 })).status).toBe(201);
    const row = id();
    const fromGoal = { goalId: laptop.id, amountMinor: 2_000_000 };
    expect((await extra({ ...over, id: row, fromGoal })).status).toBe(201);
    expect((await nowOf(cookie)).goals.flatMap((g) => g.lowered)).toMatchObject([
      { id: row, goalId: laptop.id, amountMinor: 2_000_000 },
    ]);
    expect((await send("DELETE", `/api/plans/extra/${row}`, undefined, cookie)).status).toBe(200);
    expect((await nowOf(cookie)).goals.flatMap((g) => g.lowered)).toEqual([]);
  });

  it("Already saved, new or changed: at most what is in no goal, plus what the goal has", async () => {
    const { cookie, laptop } = await goals();
    const add = (startMinor: number) => send("POST", "/api/savings-goals", japan({ startMinor }), cookie);
    expect(await problemsOf(await add(1_000_001))).toEqual(["start"]);
    const change = (body: object) => send("PATCH", `/api/savings-goals/${laptop.id}`, body, cookie);
    expect(await problemsOf(await change({ startMinor: 4_000_001 }))).toEqual(["start"]);
    expect((await change({ startMinor: 4_000_000 })).status).toBe(200);
    expect(await problemsOf(await add(1))).toEqual(["start"]);
    // Goals that show too much already: nothing more, but the goal can still be renamed.
    await oldTakeOut(1_000_000, cookie);
    expect((await change({ name: "New laptop", startMinor: 4_000_000 })).status).toBe(200);
    expect(await problemsOf(await change({ startMinor: 4_000_001 }))).toEqual(["start"]);
    expect((await change({ startMinor: 3_000_000 })).status).toBe(200);
  });
});
