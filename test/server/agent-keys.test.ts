import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { suggestSalaryDay, todayIn } from "../../src/money";
import { call, signIn } from "./helpers";

/**
 * Agent keys (ADR 0005, spec 13): a key the user makes in Settings that lets an
 * agent save spends for them, and read only what it needs to pick a place, pot
 * or card. It opens nothing else and cannot sign in.
 */

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());

async function setUp(user: "demo" | "second" = "second") {
  const u = await signIn(user);
  for (const t of ["agent_key", "spend", "income", "cycle", "settings", "place", "pot", "card"]) {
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
  const now = Date.now();
  const purse = crypto.randomUUID();
  const bank = crypto.randomUUID();
  const stopped = crypto.randomUUID();
  const pot = crypto.randomUUID();
  const card = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "insert into place (id, user_id, name, currency, kind, sort_order, archived, created_at, updated_at) values (?, ?, 'Purse', 'LKR', 'spending', 0, 0, ?, ?)",
    ).bind(purse, u.id, now, now),
    env.DB.prepare(
      "insert into place (id, user_id, name, currency, kind, sort_order, archived, created_at, updated_at) values (?, ?, 'Bank', 'LKR', 'spending', 1, 0, ?, ?)",
    ).bind(bank, u.id, now, now),
    env.DB.prepare(
      "insert into place (id, user_id, name, currency, kind, sort_order, archived, created_at, updated_at) values (?, ?, 'Old wallet', 'LKR', 'spending', 2, 1, ?, ?)",
    ).bind(stopped, u.id, now, now),
    env.DB.prepare(
      "insert into pot (id, user_id, name, currency, usual_amount_minor, archived, created_at, updated_at) values (?, ?, 'Groceries', 'LKR', 1800000, 0, ?, ?)",
    ).bind(pot, u.id, now, now),
    env.DB.prepare(
      "insert into card (id, user_id, name, currency, archived, created_at, updated_at) values (?, ?, 'Visa', 'LKR', 0, ?, ?)",
    ).bind(card, u.id, now, now),
  ]);
  return { ...u, cycleId, purse, bank, stopped, pot, card };
}

const send = (method: string, path: string, body: unknown, cookie?: string) =>
  call(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, cookie);

const withKey = (key: string, method: string, path: string, body?: unknown) =>
  call(path, {
    method,
    headers: { authorization: `Bearer ${key}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

interface Made {
  id: string;
  name: string;
  prefix: string;
  key: string;
}

async function makeKey(cookie: string, name = "Claude") {
  const res = await send("POST", "/api/agent-keys", { name }, cookie);
  expect(res.status).toBe(201);
  return res.json<Made>();
}

async function hashOf(key: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("agent keys (ADR 0005, spec 13)", () => {
  it("makes a key shown once, keeps only its hash, and lists it without the key", async () => {
    const u = await setUp();
    const made = await makeKey(u.cookie, " Claude Duet ");
    expect(made.name).toBe("Claude Duet");
    expect(made.key).toMatch(/^sa_agent_[A-Za-z0-9_-]{43}$/);
    expect(made.key.startsWith(made.prefix)).toBe(true);

    const row = await env.DB.prepare("select * from agent_key where id = ?")
      .bind(made.id)
      .first<Record<string, unknown>>();
    expect(row?.key_hash).toBe(await hashOf(made.key));
    expect(JSON.stringify(row)).not.toContain(made.key);

    const list = await send("GET", "/api/agent-keys", undefined, u.cookie);
    expect(list.status).toBe(200);
    const text = await list.text();
    expect(text).not.toContain(made.key);
    expect(JSON.parse(text)).toEqual({
      keys: [
        {
          id: made.id,
          name: "Claude Duet",
          prefix: made.prefix,
          createdAt: expect.any(String),
          lastUsedAt: null,
        },
      ],
    });
  });

  it("needs a name, and allows at most 5 keys", async () => {
    const u = await setUp();
    expect((await send("POST", "/api/agent-keys", { name: "  " }, u.cookie)).status).toBe(400);
    for (let i = 0; i < 5; i++) await makeKey(u.cookie, `k${i}`);
    const sixth = await send("POST", "/api/agent-keys", { name: "k5" }, u.cookie);
    expect(sixth.status).toBe(409);
    expect(await sixth.json()).toEqual({ error: "too_many" });
  });

  it("lets the agent read the places, pots and cards in use, and nothing more", async () => {
    const u = await setUp();
    const { key } = await makeKey(u.cookie);
    const res = await withKey(key, "GET", "/api/agent/choices");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      today: today(),
      spendingCurrency: "LKR",
      places: [
        { id: u.purse, name: "Purse", currency: "LKR" },
        { id: u.bank, name: "Bank", currency: "LKR" },
      ],
      pots: [{ id: u.pot, name: "Groceries", currency: "LKR" }],
      cards: [{ id: u.card, name: "Visa", currency: "LKR" }],
    });
  });

  it("saves a spend with the same checks as the app, once, and marks the key used", async () => {
    const u = await setUp();
    const made = await makeKey(u.cookie);
    const id = crypto.randomUUID();
    const spend = {
      id,
      spentOn: today(),
      spentAt: "15:16",
      amountMinor: 32_911,
      note: "PickMe ride",
      placeId: u.bank,
    };
    const res = await withKey(made.key, "POST", "/api/agent/spends", spend);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, cycleId: u.cycleId });

    // Sent again (an agent retrying): answered as saved, not saved twice.
    const again = await withKey(made.key, "POST", "/api/agent/spends", spend);
    expect(await again.json()).toEqual({ ok: true, cycleId: u.cycleId, already: true });

    const cur = await (await call("/api/current", {}, u.cookie)).json<{
      spends: Record<string, unknown>[];
    }>();
    expect(cur.spends).toEqual([
      expect.objectContaining({
        id,
        amountMinor: 32_911,
        note: "PickMe ride",
        placeId: u.bank,
        spentAt: "15:16",
      }),
    ]);

    // The app's own checks: a stopped place is refused.
    const bad = await withKey(made.key, "POST", "/api/agent/spends", {
      ...spend,
      id: crypto.randomUUID(),
      placeId: u.stopped,
    });
    expect(bad.status).toBe(400);

    const list = await (await send("GET", "/api/agent-keys", undefined, u.cookie)).json<{
      keys: { lastUsedAt: string | null }[];
    }>();
    expect(list.keys[0]?.lastUsedAt).not.toBeNull();
  });

  it("records money lent to a person from a place, and never money borrowed", async () => {
    const u = await setUp();
    const { key } = await makeKey(u.cookie);
    await env.DB.prepare("delete from person_debt where user_id = ?").bind(u.id).run();
    const id = crypto.randomUUID();
    const lent = { id, direction: "lent", personName: " Bruno ", amountMinor: 30_000, placeId: u.purse };
    const res = await withKey(key, "POST", "/api/agent/people", lent);
    expect(res.status).toBe(201);
    const row = await env.DB.prepare(
      "select person_name, direction, amount_minor, place_id, made_on from person_debt where id = ? and user_id = ?",
    )
      .bind(id, u.id)
      .first();
    expect(row).toEqual({
      person_name: "Bruno",
      direction: "lent",
      amount_minor: 30_000,
      place_id: u.purse,
      made_on: today(),
    });

    // Sent again: it is there already, nothing doubles. Its id for another amount is refused.
    const again = await withKey(key, "POST", "/api/agent/people", lent);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, already: true });
    const other = { ...lent, amountMinor: 40_000 };
    expect((await withKey(key, "POST", "/api/agent/people", other)).status).toBe(409);

    const borrowed = await withKey(key, "POST", "/api/agent/people", {
      id: crypto.randomUUID(),
      direction: "borrowed",
      personName: "Bruno",
      amountMinor: 100,
      incomeId: crypto.randomUUID(),
    });
    expect(borrowed.status).toBe(400);
    expect(await borrowed.json()).toEqual({ error: "lent_only" });
    expect(
      await env.DB.prepare("select count(*) as n from person_debt where user_id = ?").bind(u.id).first("n"),
    ).toBe(1);
  });

  it("opens nothing else: no app routes, no key routes, no sign-in", async () => {
    const u = await setUp();
    const { key } = await makeKey(u.cookie);
    for (const [method, path, body] of [
      ["GET", "/api/me"],
      ["GET", "/api/current"],
      ["GET", "/api/export"],
      ["GET", "/api/agent-keys"],
      ["POST", "/api/agent-keys", { name: "more" }],
      ["PATCH", `/api/spends/${crypto.randomUUID()}`, { amountMinor: 1 }],
      [
        "POST",
        "/api/people",
        { id: crypto.randomUUID(), direction: "lent", personName: "x", amountMinor: 1 },
      ],
      ["POST", "/api/account/delete", { confirm: "DELETE" }],
    ] as const) {
      const res = await withKey(key, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    const session = await withKey(key, "GET", "/api/auth/get-session");
    expect(await session.json()).toBeNull();
    expect(
      await env.DB.prepare("select count(*) as n from agent_key where user_id = ?").bind(u.id).first("n"),
    ).toBe(1);
  });

  it("refuses no key, a wrong key, a key sent another way, and a session cookie", async () => {
    const u = await setUp();
    const { key } = await makeKey(u.cookie);
    expect((await call("/api/agent/choices")).status).toBe(401);
    expect((await withKey(`${key.slice(0, -1)}x`, "GET", "/api/agent/choices")).status).toBe(401);
    expect((await withKey("", "GET", "/api/agent/choices")).status).toBe(401);
    expect((await call("/api/agent/choices", { headers: { "x-api-key": key } })).status).toBe(401);
    expect((await call("/api/agent/choices", {}, u.cookie)).status).toBe(401);
  });

  it("stops working the moment it is removed", async () => {
    const u = await setUp();
    const made = await makeKey(u.cookie);
    expect((await withKey(made.key, "GET", "/api/agent/choices")).status).toBe(200);
    const del = await send("DELETE", `/api/agent-keys/${made.id}`, undefined, u.cookie);
    expect(del.status).toBe(200);
    expect((await withKey(made.key, "GET", "/api/agent/choices")).status).toBe(401);
    expect((await send("DELETE", `/api/agent-keys/${made.id}`, undefined, u.cookie)).status).toBe(404);
  });

  it("only ever reaches its own user's data", async () => {
    const first = await setUp("demo");
    const second = await setUp("second");
    const firstKey = await makeKey(first.cookie);
    const secondKey = await makeKey(second.cookie);

    // The second user's key sees only the second user's places.
    const choices = await (await withKey(secondKey.key, "GET", "/api/agent/choices")).text();
    expect(choices).not.toContain(first.purse);

    // Aimed at the first user's place: refused, nothing saved for the first user.
    const res = await withKey(secondKey.key, "POST", "/api/agent/spends", {
      id: crypto.randomUUID(),
      spentOn: today(),
      amountMinor: 100,
      placeId: first.purse,
    });
    expect(res.status).toBe(400);
    expect(
      await env.DB.prepare("select count(*) as n from spend where user_id = ?").bind(first.id).first("n"),
    ).toBe(0);

    // Nor can the second user list or remove the first user's key.
    const list = await (await send("GET", "/api/agent-keys", undefined, second.cookie)).text();
    expect(list).not.toContain(firstKey.id);
    expect((await send("DELETE", `/api/agent-keys/${firstKey.id}`, undefined, second.cookie)).status).toBe(
      404,
    );
    expect((await withKey(firstKey.key, "GET", "/api/agent/choices")).status).toBe(200);
  });
});
