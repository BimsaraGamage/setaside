import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { addDays, suggestSalaryDay, todayIn } from "../../src/money";
import { call, signIn } from "./helpers";

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());

/** A fresh demo user with first use done today: Rs 90,000 held. */
async function setUp(startedOn?: string) {
  const u = await signIn("second");
  for (const t of ["spend", "income", "cycle", "settings"]) {
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
  }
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
  if (startedOn) {
    await env.DB.prepare("update cycle set started_on = ? where id = ?").bind(startedOn, cycleId).run();
  }
  return { ...u, cycleId };
}

const send = (method: string, path: string, body: unknown, cookie: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

async function spendsOf(cookie: string) {
  const cur = await (await call("/api/current", {}, cookie)).json<{ spends: unknown[] }>();
  return cur.spends;
}

describe("spends (item 4, spec 7)", () => {
  it("adds a spend to the current cycle, in the spending currency, and lists it", async () => {
    const { cookie, cycleId } = await setUp();
    const id = crypto.randomUUID();
    const res = await send(
      "POST",
      "/api/spends",
      { id, spentOn: today(), amountMinor: 185_000, note: " lunch " },
      cookie,
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, cycleId });
    expect(await spendsOf(cookie)).toEqual([
      {
        id,
        spentOn: today(),
        spentAt: null,
        currency: "LKR",
        amountMinor: 185_000,
        note: "lunch",
        potId: null,
        cardId: null,
        oneOff: false,
        placeId: null,
        toFinish: false,
        splitId: null,
        bankLeftMinor: null,
        bankLeftAt: null,
        createdAt: expect.any(Number),
      },
    ]);
  });

  it("saves no note when it is empty", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    await send("POST", "/api/spends", { id, spentOn: today(), amountMinor: 100, note: "  " }, cookie);
    expect(await spendsOf(cookie)).toMatchObject([{ id, note: null }]);
  });

  it("can be dated back within the current cycle only, never ahead", async () => {
    const { cookie } = await setUp(addDays(today(), -3));
    const ok = await send(
      "POST",
      "/api/spends",
      { id: crypto.randomUUID(), spentOn: addDays(today(), -3), amountMinor: 100 },
      cookie,
    );
    expect(ok.status).toBe(201);
    for (const spentOn of [addDays(today(), -4), addDays(today(), 1)]) {
      const res = await send(
        "POST",
        "/api/spends",
        { id: crypto.randomUUID(), spentOn, amountMinor: 100 },
        cookie,
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid", problems: ["spent_on"] });
    }
    expect(await spendsOf(cookie)).toHaveLength(1);
  });

  it("refuses amounts at zero or below, and bad bodies", async () => {
    const { cookie } = await setUp();
    const zero = await send(
      "POST",
      "/api/spends",
      { id: crypto.randomUUID(), spentOn: today(), amountMinor: 0 },
      cookie,
    );
    expect(await zero.json()).toEqual({ error: "invalid", problems: ["amount"] });
    const bad = await send("POST", "/api/spends", { id: "x", spentOn: today(), amountMinor: 1 }, cookie);
    expect(bad.status).toBe(400);
    expect(await spendsOf(cookie)).toEqual([]);
  });

  it("a resent spend (same id) is saved once (item 24, spec 11)", async () => {
    const { cookie } = await setUp();
    const b = { id: crypto.randomUUID(), spentOn: today(), amountMinor: 100 };
    expect((await send("POST", "/api/spends", b, cookie)).status).toBe(201);
    const again = await send("POST", "/api/spends", { ...b, amountMinor: 999 }, cookie);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ ok: true, already: true });
    expect(await spendsOf(cookie)).toMatchObject([{ amountMinor: 100 }]);
  });

  it("another user's spend id is refused, never treated as saved", async () => {
    const other = await signIn("demo");
    const { cookie } = await setUp();
    const b = { id: crypto.randomUUID(), spentOn: today(), amountMinor: 100 };
    expect((await send("POST", "/api/spends", b, cookie)).status).toBe(201);
    const theirs = await send("POST", "/api/spends", b, other.cookie);
    expect([404, 409]).toContain(theirs.status);
    expect(await theirs.json()).not.toMatchObject({ ok: true });
  });

  it("an unsent spend sent after its cycle ended moves to the current cycle's first day (item 24)", async () => {
    const { cookie } = await setUp(addDays(today(), -2));
    const b = { id: crypto.randomUUID(), spentOn: addDays(today(), -5), amountMinor: 100, queued: true };
    const res = await send("POST", "/api/spends", b, cookie);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ok: true, movedFrom: addDays(today(), -5) });
    expect(await spendsOf(cookie)).toMatchObject([{ id: b.id, spentOn: addDays(today(), -2) }]);
    // Not from the queue: refused as before.
    const live = { ...b, id: crypto.randomUUID(), queued: undefined };
    expect((await send("POST", "/api/spends", live, cookie)).status).toBe(400);
  });

  it("needs first use done", async () => {
    const u = await signIn("second");
    for (const t of ["spend", "income", "cycle", "settings"]) {
      await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
    }
    const res = await send(
      "POST",
      "/api/spends",
      { id: crypto.randomUUID(), spentOn: today(), amountMinor: 1 },
      u.cookie,
    );
    expect(res.status).toBe(404);
  });

  it("edits a spend: amount, date and note, checked like a new one", async () => {
    const { cookie } = await setUp(addDays(today(), -2));
    const id = crypto.randomUUID();
    await send("POST", "/api/spends", { id, spentOn: today(), amountMinor: 100, note: "tea" }, cookie);
    const res = await send(
      "PATCH",
      `/api/spends/${id}`,
      { amountMinor: 250_000, spentOn: addDays(today(), -1), note: "" },
      cookie,
    );
    expect(res.status).toBe(200);
    expect(await spendsOf(cookie)).toEqual([
      {
        id,
        spentOn: addDays(today(), -1),
        spentAt: null,
        currency: "LKR",
        amountMinor: 250_000,
        note: null,
        potId: null,
        cardId: null,
        oneOff: false,
        placeId: null,
        toFinish: false,
        splitId: null,
        bankLeftMinor: null,
        bankLeftAt: null,
        createdAt: expect.any(Number),
      },
    ]);
    const ahead = await send("PATCH", `/api/spends/${id}`, { spentOn: addDays(today(), 1) }, cookie);
    expect(ahead.status).toBe(400);
    const missing = await send("PATCH", `/api/spends/${crypto.randomUUID()}`, { amountMinor: 1 }, cookie);
    expect(missing.status).toBe(404);
  });

  it("keeps a time of day: saved, changed, cleared; a bad one is refused (SAB-109)", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    const add = { id, spentOn: today(), amountMinor: 120_000, note: "Books", spentAt: "14:05" };
    expect((await send("POST", "/api/spends", add, cookie)).status).toBe(201);
    const later = { ...add, id: crypto.randomUUID(), spentAt: "14:26" };
    expect((await send("POST", "/api/spends", later, cookie)).status).toBe(201);
    const old = { ...add, id: crypto.randomUUID(), spentAt: undefined };
    expect((await send("POST", "/api/spends", old, cookie)).status).toBe(201);
    // Newest first within the day; one with no time (an older spend) last.
    const times = async () =>
      ((await spendsOf(cookie)) as { id: string; spentAt: string | null }[]).map((s) => [s.id, s.spentAt]);
    expect(await times()).toEqual([
      [later.id, "14:26"],
      [id, "14:05"],
      [old.id, null],
    ]);
    expect((await send("PATCH", `/api/spends/${id}`, { spentAt: "13:50" }, cookie)).status).toBe(200);
    expect((await send("PATCH", `/api/spends/${later.id}`, { amountMinor: 1 }, cookie)).status).toBe(200);
    expect((await send("PATCH", `/api/spends/${old.id}`, { spentAt: null }, cookie)).status).toBe(200);
    expect(await times()).toEqual([
      [later.id, "14:26"],
      [id, "13:50"],
      [old.id, null],
    ]);
    const bad = await send("PATCH", `/api/spends/${id}`, { spentAt: "25:00" }, cookie);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ problems: ["spent_at"] });
    const badNew = await send(
      "POST",
      "/api/spends",
      { ...add, id: crypto.randomUUID(), spentAt: "2pm" },
      cookie,
    );
    expect(badNew.status).toBe(400);
  });

  it("saves a spend to finish, and a change finishes it (SAB-76)", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    const res = await send(
      "POST",
      "/api/spends",
      { id, spentOn: today(), amountMinor: 900, toFinish: true },
      cookie,
    );
    expect(res.status).toBe(201);
    expect(await spendsOf(cookie)).toMatchObject([{ id, amountMinor: 900, note: null, toFinish: true }]);
    // Changing other fields keeps it to finish; the sheet's Save sends toFinish false.
    await send("PATCH", `/api/spends/${id}`, { note: "taxi" }, cookie);
    expect(await spendsOf(cookie)).toMatchObject([{ id, note: "taxi", toFinish: true }]);
    await send("PATCH", `/api/spends/${id}`, { amountMinor: 950, toFinish: false }, cookie);
    expect(await spendsOf(cookie)).toMatchObject([{ id, amountMinor: 950, toFinish: false }]);
    const bad = await send("PATCH", `/api/spends/${id}`, { toFinish: "yes" }, cookie);
    expect(bad.status).toBe(400);
  });

  it("saves a spend to finish with no amount, and only then (SAB-83)", async () => {
    const { cookie } = await setUp();
    const id = crypto.randomUUID();
    const none = { id, spentOn: today(), amountMinor: 0 };
    expect((await send("POST", "/api/spends", none, cookie)).status).toBe(400);
    expect((await send("POST", "/api/spends", { ...none, toFinish: false }, cookie)).status).toBe(400);
    expect((await send("POST", "/api/spends", { ...none, toFinish: true }, cookie)).status).toBe(201);
    expect(await spendsOf(cookie)).toMatchObject([{ id, amountMinor: 0, toFinish: true }]);
    // Finishing it needs the amount; left to finish it may stay at none.
    expect((await send("PATCH", `/api/spends/${id}`, { toFinish: false }, cookie)).status).toBe(400);
    expect((await send("PATCH", `/api/spends/${id}`, { note: "taxi" }, cookie)).status).toBe(200);
    expect((await send("PATCH", `/api/spends/${id}`, { amountMinor: -1 }, cookie)).status).toBe(400);
    const done = await send("PATCH", `/api/spends/${id}`, { amountMinor: 1_200, toFinish: false }, cookie);
    expect(done.status).toBe(200);
    expect(await spendsOf(cookie)).toMatchObject([{ id, amountMinor: 1_200, toFinish: false }]);
    // Finished, it can't go back to no amount without Finish later.
    expect((await send("PATCH", `/api/spends/${id}`, { amountMinor: 0 }, cookie)).status).toBe(400);
  });

  it("deletes a spend for real; undo adds it back with the same id", async () => {
    const { cookie } = await setUp();
    const b = { id: crypto.randomUUID(), spentOn: today(), amountMinor: 100, note: "tea" };
    await send("POST", "/api/spends", b, cookie);
    expect((await send("DELETE", `/api/spends/${b.id}`, undefined, cookie)).status).toBe(200);
    expect(await spendsOf(cookie)).toEqual([]);
    expect((await send("DELETE", `/api/spends/${b.id}`, undefined, cookie)).status).toBe(404);
    expect((await send("POST", "/api/spends", b, cookie)).status).toBe(201);
    expect(await spendsOf(cookie)).toHaveLength(1);
  });

  it("an ended cycle is locked: its spends can't be changed or deleted", async () => {
    const { cookie, id: userId, cycleId } = await setUp(addDays(today(), -5));
    const id = crypto.randomUUID();
    await send("POST", "/api/spends", { id, spentOn: today(), amountMinor: 100 }, cookie);
    // A newer cycle starts (salary day comes with item 11).
    const now = Date.now();
    await env.DB.prepare(
      "insert into cycle (id, user_id, started_on, expected_salary_on, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
    )
      .bind(crypto.randomUUID(), userId, today(), addDays(today(), 30), now, now)
      .run();
    expect((await send("PATCH", `/api/spends/${id}`, { amountMinor: 5 }, cookie)).status).toBe(409);
    expect((await send("DELETE", `/api/spends/${id}`, undefined, cookie)).status).toBe(409);
    const row = await env.DB.prepare("select amount_minor, cycle_id from spend where id = ?")
      .bind(id)
      .first();
    expect(row).toEqual({ amount_minor: 100, cycle_id: cycleId });
  });
});
