import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, suggestSalaryDay, todayIn } from "../../src/money";
import { call, signIn } from "./helpers";

/**
 * SAB-115 · Day check (spec 10 › Past, ADR 0006): an agent sends the events of a day with its
 * key; the app shows one day's events with whether each got recorded, and he can mark one.
 */

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());

async function setUp() {
  const u = await signIn("second");
  for (const t of [
    "day_event",
    "agent_key",
    "person_debt",
    "spend",
    "income",
    "cycle",
    "settings",
    "place",
  ]) {
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  }
  const res = await call(
    "/api/first-use",
    {
      method: "POST",
      body: JSON.stringify({
        settingsId: crypto.randomUUID(),
        cycleId: crypto.randomUUID(),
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
  const made = await call(
    "/api/agent-keys",
    { method: "POST", body: JSON.stringify({ name: "Claude" }) },
    u.cookie,
  );
  expect(made.status).toBe(201);
  const { key } = await made.json<{ key: string }>();
  return { ...u, key };
}

const withKey = (key: string, method: string, path: string, body?: unknown) =>
  call(path, {
    method,
    headers: { authorization: `Bearer ${key}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const send = (cookie: string, method: string, path: string, body?: unknown) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

interface Check {
  day: string;
  rows: {
    kind: string;
    title: string;
    state: string;
    recordedIn: string | null;
    eventId: string | null;
    entryId: string | null;
  }[];
  recorded: number;
  missing: number;
  days: { day: string; recorded: number; missing: number }[];
}

async function check(cookie: string, day: string) {
  const res = await send(cookie, "GET", `/api/day-check?day=${day}`);
  expect(res.status).toBe(200);
  return res.json<Check>();
}

describe("day check (SAB-115)", () => {
  it("an agent sends events; a bank message is recorded once a spend of its amount is saved that day", async () => {
    const u = await setUp();
    const day = today();
    const sent = await withKey(u.key, "POST", "/api/agent/events", {
      events: [
        {
          ref: "sms-1",
          kind: "Bank message",
          day,
          at: "09:10",
          title: "Card used at a shop",
          amountMinor: 1_250_00,
          currency: "LKR",
        },
        {
          ref: "purse-1",
          kind: "Purse",
          day,
          at: "10:00",
          title: "Tea",
          amountMinor: 150_00,
          currency: "LKR",
        },
        {
          ref: "sms-2",
          kind: "Bank message",
          day,
          title: "Online payment",
          amountMinor: 20_00,
          currency: "USD",
        },
      ],
    });
    expect(sent.status).toBe(201);

    let out = await check(u.cookie, day);
    expect(out.rows.map((r) => [r.kind, r.state, r.recordedIn])).toEqual([
      ["Bank message", "missing", null],
      ["Purse", "missing", null],
      ["Bank message", "missing", null],
    ]);
    expect(out).toMatchObject({ recorded: 0, missing: 3 });
    expect(out.days).toHaveLength(7);
    expect(out.days[0]).toEqual({ day, recorded: 0, missing: 3 });
    expect(out.days[6]?.day).toBe(addDays(day, -6));

    // Saving the spend (here through the agent too) turns the bank message to recorded.
    const spendId = crypto.randomUUID();
    const saved = await withKey(u.key, "POST", "/api/agent/spends", {
      id: spendId,
      spentOn: day,
      spentAt: "09:12",
      amountMinor: 1_250_00,
      note: "Groceries",
    });
    expect(saved.status).toBe(201);
    out = await check(u.cookie, day);
    expect(out.rows[0]).toMatchObject({
      state: "recorded",
      recordedIn: "Setaside: Groceries",
      entryId: spendId,
    });
    expect(out).toMatchObject({ recorded: 1, missing: 2 });
  });

  it("a resend changes the same row and keeps his mark; marks can be undone", async () => {
    const u = await setUp();
    const day = today();
    const one = {
      ref: "sms-1",
      kind: "Bank message",
      day,
      title: "Card used",
      amountMinor: 900_00,
      currency: "LKR",
    };
    expect((await withKey(u.key, "POST", "/api/agent/events", { events: [one] })).status).toBe(201);
    const id = (await check(u.cookie, day)).rows[0]?.eventId as string;

    expect((await send(u.cookie, "POST", `/api/day-check/${id}/mark`, { mark: "not_needed" })).status).toBe(
      200,
    );
    await withKey(u.key, "POST", "/api/agent/events", {
      events: [{ ...one, title: "Card used at a shop" }],
    });
    let out = await check(u.cookie, day);
    expect(out.rows).toEqual([
      expect.objectContaining({ eventId: id, title: "Card used at a shop", state: "not_needed" }),
    ]);
    expect(out).toMatchObject({ recorded: 0, missing: 0 });

    await send(u.cookie, "POST", `/api/day-check/${id}/mark`, { mark: null });
    out = await check(u.cookie, day);
    expect(out.rows[0]?.state).toBe("missing");
  });

  it("refuses an event with no amount or currency, bad days and times, and too many at once", async () => {
    const u = await setUp();
    const day = today();
    const base = { ref: "x", kind: "Bank message", day, title: "x", amountMinor: 100, currency: "LKR" };
    for (const e of [
      { ...base, amountMinor: undefined },
      { ...base, currency: undefined },
      { ...base, amountMinor: 0 },
      { ...base, currency: "rs" },
      { ...base, day: "2026-02-30" },
      { ...base, at: "25:00" },
      { ...base, title: " " },
    ]) {
      expect((await withKey(u.key, "POST", "/api/agent/events", { events: [e] })).status).toBe(400);
    }
    const many = Array.from({ length: 101 }, (_, i) => ({ ...base, ref: `r${i}` }));
    expect((await withKey(u.key, "POST", "/api/agent/events", { events: many })).status).toBe(400);
    expect((await send(u.cookie, "GET", "/api/day-check?day=yesterday")).status).toBe(400);
    expect(
      (await send(u.cookie, "POST", `/api/day-check/${crypto.randomUUID()}/mark`, { mark: "recorded" }))
        .status,
    ).toBe(404);
  });

  it("a session can't send events, and a key can't read the day check", async () => {
    const u = await setUp();
    const body = {
      events: [{ ref: "x", kind: "k", day: today(), title: "x", amountMinor: 1, currency: "LKR" }],
    };
    expect((await send(u.cookie, "POST", "/api/agent/events", body)).status).toBe(401);
    expect((await withKey(u.key, "GET", `/api/day-check?day=${today()}`)).status).toBe(401);
  });
});
