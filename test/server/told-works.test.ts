import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TELL_WORKS_FOR_MS, tellWhatWorks } from "../../src/worker/told-works";
import { call } from "./helpers";
import { decrypt, RFC } from "./push-phone";

// SAB-190: he is told when something Tell it could not do, or read wrong, works now.

/** 12:00 in Colombo (UTC+5:30) on Fri 20 Nov 2026. */
const NOON = Date.UTC(2026, 10, 20, 6, 30);
const HOUR = 3600 * 1000;

let sent: { endpoint: string; message: { title: string; body: string; url: string; tag: string } }[] = [];
let status = 201;

beforeEach(async () => {
  sent = [];
  status = 201;
  await env.DB.batch([
    env.DB.prepare("delete from push_subscription"),
    env.DB.prepare("delete from feedback"),
  ]);
  vi.stubGlobal("fetch", async (endpoint: string, init: RequestInit) => {
    const text = await decrypt(
      new Uint8Array(init.body as ArrayBuffer),
      RFC.uaPublic,
      RFC.uaPrivate,
      RFC.auth,
    );
    sent.push({ endpoint, message: JSON.parse(text) });
    return new Response(null, { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function person({ device = true } = {}) {
  const fresh = crypto.randomUUID().slice(0, 12);
  const res = await call("/api/auth/demo/sign-in", { method: "POST", body: JSON.stringify({ fresh }) });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const { user } = await res.json<{ user: { id: string } }>();
  await env.DB.prepare(
    `insert into settings (id, user_id, salary_currency, spending_currency, home_time_zone, usual_pay_day, created_at, updated_at)
      values (?, ?, 'LKR', 'LKR', 'Asia/Colombo', 25, 1, 1)`,
  )
    .bind(crypto.randomUUID(), user.id)
    .run();
  const endpoint = `https://fcm.googleapis.com/fcm/send/${fresh}`;
  const body = JSON.stringify({ endpoint, p256dh: RFC.uaPublic, auth: RFC.auth });
  if (device) await call("/api/push-subscriptions", { method: "POST", body }, cookie);
  const feedback = async (at: number, over: { status?: string; from?: string } = {}) => {
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `insert into feedback (id, user_id, kind, text, context, trail, status, created_at, updated_at)
        values (?, ?, 'problem', 'Tell it: can''t do this yet\n"split 9,999 with Felix"', ?, '[]', ?, 1, ?)`,
    )
      .bind(id, user.id, JSON.stringify({ from: over.from ?? "tell-it" }), over.status ?? "done", at)
      .run();
    return id;
  };
  return { id: user.id, endpoint, feedback };
}

describe("told that it works", () => {
  it("once, on his own devices, with nothing he said in it", async () => {
    const u = await person();
    const other = await person();
    await u.feedback(NOON - HOUR);
    expect(await tellWhatWorks(env, NOON, 8)).toBe(1);
    expect(sent.map((s) => s.endpoint)).toEqual([u.endpoint]);
    expect(sent[0]?.message).toMatchObject({ title: "Tell it", url: "/#Settings" });
    expect(sent[0]?.message.body).not.toMatch(/\d|Felix|split/);
    await tellWhatWorks(env, NOON + HOUR / 4, 8);
    expect(sent).toHaveLength(1);
    expect(other.endpoint).not.toBe(u.endpoint);
  });

  it("opens the ask while Tell it still has it", async () => {
    const u = await person();
    const id = await u.feedback(NOON - HOUR);
    await env.DB.prepare(
      "insert into helper_ask (id, user_id, state, text, reads, asked_at, created_at, updated_at) values (?, ?, 'answered', 'x', '[]', 1, 1, 1)",
    )
      .bind(id, u.id)
      .run();
    await tellWhatWorks(env, NOON, 8);
    expect(sent[0]?.message.url).toBe(`/?told=${id}`);
  });

  it("several at once are one alert", async () => {
    const u = await person();
    await u.feedback(NOON - HOUR);
    await u.feedback(NOON - HOUR);
    await tellWhatWorks(env, NOON, 8);
    await tellWhatWorks(env, NOON, 8);
    expect(sent.map((s) => s.message.body)).toEqual([expect.stringMatching(/^2 things /)]);
  });

  it("not for feedback he wrote himself, one not done, or old news", async () => {
    const u = await person();
    await u.feedback(NOON - HOUR, { from: "settings" });
    for (const s of ["planned", "ready", "not doing"]) await u.feedback(NOON - HOUR, { status: s });
    await u.feedback(NOON - TELL_WORKS_FOR_MS);
    expect(await tellWhatWorks(env, NOON, 8)).toBe(0);
    expect(sent).toEqual([]);
  });

  it("set done at night: told from 08:00", async () => {
    const u = await person();
    await u.feedback(NOON - 11 * HOUR);
    await tellWhatWorks(env, NOON - 4 * HOUR - 1, 8); // 07:59
    expect(sent).toEqual([]);
    await tellWhatWorks(env, NOON - 4 * HOUR, 8);
    expect(sent).toHaveLength(1);
    await u.feedback(NOON + 8 * HOUR);
    await tellWhatWorks(env, NOON + 9 * HOUR, 8); // 21:00
    expect(sent).toHaveLength(1);
  });

  it("tried again when no device took it, or the run had no pushes left", async () => {
    const u = await person();
    await u.feedback(NOON - HOUR);
    await tellWhatWorks(env, NOON, 0);
    expect(sent).toEqual([]);
    status = 500;
    await tellWhatWorks(env, NOON, 8);
    status = 201;
    expect(await tellWhatWorks(env, NOON, 8)).toBe(1);
    expect(await tellWhatWorks(env, NOON, 8)).toBe(0);
  });
});
