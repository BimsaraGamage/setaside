import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, suggestSalaryDay, todayIn } from "../../src/money";
import { call, signIn } from "./helpers";

// Item 10 · Savings and extra income (spec 5).

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());

const TABLES = ["savings_movement", "commitment", "spend", "income", "cycle", "settings"];

/** A fresh user with first use done today: Rs 90,000 held. */
async function setUp() {
  const u = await signIn("second");
  for (const t of TABLES) await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  const cycleId = crypto.randomUUID();
  const res = await call(
    "/api/first-use",
    {
      method: "POST",
      body: JSON.stringify({
        settingsId: crypto.randomUUID(),
        cycleId,
        incomeId: crypto.randomUUID(),
        salaryCurrency: "LKR",
        spendingCurrency: "LKR",
        homeTimeZone: TZ,
        usualPayDay: 25,
        heldMinor: 9_000_000,
        expectedSalaryOn: suggestSalaryDay(today(), 25),
      }),
    },
    u.cookie,
  );
  expect(res.status).toBe(201);
  return { ...u, cycleId };
}

const send = (method: string, path: string, body: unknown, cookie: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

interface Line {
  id: string;
  kind: string;
  amountMinor: number;
  on: string;
  name: string | null;
}

async function currentOf(cookie: string) {
  return (await call("/api/current", {}, cookie)).json<{
    savings: Line[];
    incomes: {
      id: string;
      kind: string;
      amountMinor: number;
      toSavingsMinor: number;
      receivedOn: string;
      note: string | null;
      placeId: string | null;
    }[];
    commitments: { id: string; kind: string }[];
  }>();
}

const move = (kind: string, amountMinor: number) => ({ id: crypto.randomUUID(), kind, amountMinor });

describe("savings (item 10, spec 5)", () => {
  it("sent again it is there once, all of it taken out too; its id for another amount is refused", async () => {
    const { cookie } = await setUp();
    const extra = { id: crypto.randomUUID(), kind: "extra", amountMinor: 700, toSavingsMinor: 0 };
    for (const [path, body] of [
      ["/api/savings-movements", move("put_in", 5_000)],
      ["/api/savings-movements", move("take_out", 5_000)],
      ["/api/incomes", extra],
    ] as const) {
      expect((await send("POST", path, body, cookie)).status).toBe(201);
      const again = await send("POST", path, body, cookie);
      expect(await again.json()).toEqual({ ok: true, already: true });
      const other = { ...body, amountMinor: body.amountMinor + 1 };
      expect((await send("POST", path, other, cookie)).status).toBeGreaterThanOrEqual(400);
    }
    const cur = await currentOf(cookie);
    expect(cur.savings.map((s) => s.amountMinor).sort()).toEqual([-5_000, 5_000]);
    expect(cur.incomes.filter((i) => i.id === extra.id)).toHaveLength(1);
  });

  it("Put in and Take out are dated today and listed newest first, take-outs below zero", async () => {
    const { cookie, cycleId } = await setUp();
    const a = move("put_in", 5_000_000);
    const b = move("take_out", 1_200_000);
    expect((await send("POST", "/api/savings-movements", a, cookie)).status).toBe(201);
    expect((await send("POST", "/api/savings-movements", b, cookie)).status).toBe(201);
    const { savings } = await currentOf(cookie);
    expect(savings).toEqual(
      expect.arrayContaining([
        {
          id: a.id,
          kind: "put_in",
          cycleId,
          currency: "LKR",
          amountMinor: 5_000_000,
          on: today(),
          name: null,
        },
        {
          id: b.id,
          kind: "take_out",
          cycleId,
          currency: "LKR",
          amountMinor: -1_200_000,
          on: today(),
          name: null,
        },
      ]),
    );
    expect(savings).toHaveLength(2);
  });

  it("Take out can't go past what is saved", async () => {
    const { cookie } = await setUp();
    await send("POST", "/api/savings-movements", move("put_in", 500_000), cookie);
    const res = await send("POST", "/api/savings-movements", move("take_out", 500_001), cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid", problems: ["too_much"] });
    expect((await send("POST", "/api/savings-movements", move("take_out", 500_000), cookie)).status).toBe(
      201,
    );
  });

  it("refuses zero, below zero, and other kinds", async () => {
    const { cookie } = await setUp();
    for (const body of [move("put_in", 0), move("put_in", -5), move("opening", 5), move("prepayment", 5)]) {
      expect((await send("POST", "/api/savings-movements", body, cookie)).status).toBe(400);
    }
    expect((await currentOf(cookie)).savings).toEqual([]);
  });

  it("delete (Undo) removes a movement of the current cycle; an ended cycle's is locked", async () => {
    const { cookie, id: userId } = await setUp();
    const a = move("put_in", 5_000_000);
    await send("POST", "/api/savings-movements", a, cookie);
    expect((await send("DELETE", `/api/savings-movements/${a.id}`, undefined, cookie)).status).toBe(200);
    expect((await currentOf(cookie)).savings).toEqual([]);

    const b = move("put_in", 5_000_000);
    await send("POST", "/api/savings-movements", b, cookie);
    // A newer cycle starts: the old one is locked.
    const now = Date.now();
    await env.DB.prepare(
      "insert into cycle (id, user_id, started_on, expected_salary_on, created_at, updated_at) values (?, ?, '2999-01-01', '2999-02-01', ?, ?)",
    )
      .bind(crypto.randomUUID(), userId, now, now)
      .run();
    expect((await send("DELETE", `/api/savings-movements/${b.id}`, undefined, cookie)).status).toBe(409);
    // Savings last across cycles.
    expect((await currentOf(cookie)).savings.map((l) => l.id)).toEqual([b.id]);
  });
});

describe("add income (item 10, spec 5)", () => {
  it("extra income is stored in the current cycle, dated today, with its split", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    const res = await send(
      "POST",
      "/api/incomes",
      { id, kind: "extra", amountMinor: 5_000_000, toSavingsMinor: 2_000_000 },
      cookie,
    );
    expect(res.status).toBe(201);
    const cur = await currentOf(cookie);
    expect(cur.incomes.find((i) => i.id === id)).toEqual(
      expect.objectContaining({
        kind: "extra",
        amountMinor: 5_000_000,
        toSavingsMinor: 2_000_000,
        receivedOn: today(),
      }),
    );
    // The savings part is a savings movement.
    expect(cur.savings).toEqual([expect.objectContaining({ id, kind: "income", amountMinor: 2_000_000 })]);
  });

  it("refuses a split past the amount, and kinds made elsewhere (borrowed and paid back go with their person)", async () => {
    const { cookie } = await setUp();
    for (const body of [
      { kind: "extra", amountMinor: 100, toSavingsMinor: 101 },
      { kind: "extra", amountMinor: 0, toSavingsMinor: 0 },
      { kind: "salary", amountMinor: 100, toSavingsMinor: 0 },
      { kind: "borrowed", amountMinor: 100, toSavingsMinor: 0 },
      { kind: "paid_back", amountMinor: 100, toSavingsMinor: 0 },
    ]) {
      expect((await send("POST", "/api/incomes", { id: crypto.randomUUID(), ...body }, cookie)).status).toBe(
        400,
      );
    }
    expect((await currentOf(cookie)).incomes).toHaveLength(1);
  });

  it("delete (Undo) removes extra income only, never the opening money", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    await send("POST", "/api/incomes", { id, kind: "extra", amountMinor: 100, toSavingsMinor: 0 }, cookie);
    expect((await send("DELETE", `/api/incomes/${id}`, undefined, cookie)).status).toBe(200);
    const [opening] = (await currentOf(cookie)).incomes;
    expect(opening?.kind).toBe("opening");
    expect((await send("DELETE", `/api/incomes/${opening?.id}`, undefined, cookie)).status).toBe(404);
  });
});

describe("Income list (SAB-90)", () => {
  it("keeps who or what it came from, trimmed; blank is none; too long is refused", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    const body = { kind: "extra", amountMinor: 269_753, toSavingsMinor: 0 };
    expect(
      (await send("POST", "/api/incomes", { id, ...body, note: "  Greta, drinks night " }, cookie)).status,
    ).toBe(201);
    const blank = crypto.randomUUID();
    expect((await send("POST", "/api/incomes", { id: blank, ...body, note: "  " }, cookie)).status).toBe(201);
    const long = { id: crypto.randomUUID(), ...body, note: "x".repeat(81) };
    expect((await send("POST", "/api/incomes", long, cookie)).status).toBe(400);
    const { incomes } = await currentOf(cookie);
    expect(incomes.find((i) => i.id === id)?.note).toBe("Greta, drinks night");
    expect(incomes.find((i) => i.id === blank)?.note).toBeNull();
  });

  it("Undo of a delete puts it back with the same id on its own day, only inside this cycle", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    const body = { id, kind: "loan", amountMinor: 100, toSavingsMinor: 40, note: "Bank loan" };
    await send("POST", "/api/incomes", body, cookie);
    expect((await send("DELETE", `/api/incomes/${id}`, undefined, cookie)).status).toBe(200);
    // The cycle started today: yesterday and tomorrow are outside it.
    for (const receivedOn of [addDays(today(), -1), addDays(today(), 1), "4 Dec"]) {
      expect((await send("POST", "/api/incomes", { ...body, receivedOn }, cookie)).status).toBe(400);
    }
    expect((await send("POST", "/api/incomes", { ...body, receivedOn: today() }, cookie)).status).toBe(201);
    expect((await currentOf(cookie)).incomes.find((i) => i.id === id)).toEqual(
      expect.objectContaining({ kind: "loan", amountMinor: 100, toSavingsMinor: 40, note: "Bank loan" }),
    );
  });
});

describe("edit an income (SAB-112)", () => {
  it("changes extra income in place: same id and day, the new split counts in savings", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    await send(
      "POST",
      "/api/incomes",
      { id, kind: "extra", amountMinor: 500_000, toSavingsMinor: 0 },
      cookie,
    );
    const before = (await currentOf(cookie)).incomes.find((i) => i.id === id);
    const change = { kind: "extra", amountMinor: 600_000, toSavingsMinor: 600_000, note: " Bonus " };
    expect((await send("PATCH", `/api/incomes/${id}`, change, cookie)).status).toBe(200);
    const cur = await currentOf(cookie);
    expect(cur.incomes.filter((i) => i.kind === "extra")).toEqual([
      expect.objectContaining({
        id,
        amountMinor: 600_000,
        toSavingsMinor: 600_000,
        note: "Bonus",
        receivedOn: before?.receivedOn,
      }),
    ]);
    expect(cur.savings).toEqual([expect.objectContaining({ id, kind: "income", amountMinor: 600_000 })]);
    // Undo: the old values back.
    const undo = { kind: "extra", amountMinor: 500_000, toSavingsMinor: 0, note: null };
    expect((await send("PATCH", `/api/incomes/${id}`, undo, cookie)).status).toBe(200);
    const back = await currentOf(cookie);
    expect(back.incomes.find((i) => i.id === id)).toEqual(
      expect.objectContaining({ amountMinor: 500_000, toSavingsMinor: 0, note: null }),
    );
    expect(back.savings).toEqual([]);
  });

  it("refuses the opening money, a bad split, and a cut in savings already taken out", async () => {
    const { cookie } = await setUp();
    const [opening] = (await currentOf(cookie)).incomes;
    const ok = { kind: "extra", amountMinor: 100, toSavingsMinor: 0 };
    expect((await send("PATCH", `/api/incomes/${opening?.id}`, ok, cookie)).status).toBe(404);
    expect((await send("PATCH", `/api/incomes/${crypto.randomUUID()}`, ok, cookie)).status).toBe(404);
    const id = crypto.randomUUID();
    await send(
      "POST",
      "/api/incomes",
      { id, kind: "extra", amountMinor: 400_000, toSavingsMinor: 400_000 },
      cookie,
    );
    const bad = await send("PATCH", `/api/incomes/${id}`, { ...ok, toSavingsMinor: 101 }, cookie);
    expect(bad.status).toBe(400);
    expect((await send("PATCH", `/api/incomes/${id}`, { ...ok, kind: "borrowed" }, cookie)).status).toBe(400);
    // Rs 3,000 of the Rs 4,000 saved is taken out again: the income may keep no less than Rs 3,000 there.
    await send("POST", "/api/savings-movements", move("take_out", 300_000), cookie);
    const cut = { kind: "extra", amountMinor: 400_000, toSavingsMinor: 299_999 };
    const refused = await send("PATCH", `/api/incomes/${id}`, cut, cookie);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "invalid", problems: ["savings_spent"] });
    const fine = await send("PATCH", `/api/incomes/${id}`, { ...cut, toSavingsMinor: 300_000 }, cookie);
    expect(fine.status).toBe(200);
  });
});

describe("savings set-aside (item 10, spec 3, 5)", () => {
  it("is a commitment kind; what is moved on it counts as savings, all cycles", async () => {
    const { cookie } = await setUp();
    const k = {
      id: crypto.randomUUID(),
      kind: "savings",
      name: "Savings",
      plannedMinor: 2_000_000,
      dueOn: today(),
    };
    expect((await send("POST", "/api/commitments", k, cookie)).status).toBe(201);
    const p = { id: crypto.randomUUID(), amountMinor: 2_000_000, paidOn: today(), finish: true };
    expect((await send("POST", `/api/commitments/${k.id}/payments`, p, cookie)).status).toBe(201);
    const cur = await currentOf(cookie);
    expect(cur.commitments).toEqual([expect.objectContaining({ id: k.id, kind: "savings" })]);
    expect(cur.savings).toEqual([
      expect.objectContaining({ id: p.id, kind: "set_aside", amountMinor: 2_000_000, name: "Savings" }),
    ]);
  });

  it("a bill can be switched to savings and back; other kinds are refused", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    await send("POST", "/api/commitments", { id, name: "Rent", plannedMinor: 100, dueOn: today() }, cookie);
    expect((await currentOf(cookie)).commitments[0]?.kind).toBe("bill");
    expect((await send("PATCH", `/api/commitments/${id}`, { kind: "savings" }, cookie)).status).toBe(200);
    expect((await currentOf(cookie)).commitments[0]?.kind).toBe("savings");
    expect((await send("PATCH", `/api/commitments/${id}`, { kind: "card_bill" }, cookie)).status).toBe(400);
    const other = { id: crypto.randomUUID(), kind: "card_bill", name: "x", plannedMinor: 1, dueOn: today() };
    expect((await send("POST", "/api/commitments", other, cookie)).status).toBe(400);
  });
});
