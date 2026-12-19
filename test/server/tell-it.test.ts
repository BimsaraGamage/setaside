import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { suggestSalaryDay, todayIn } from "../../src/money";
import { tellModel } from "../../src/worker/tell-it";
import { call, signIn } from "./helpers";

/**
 * Tell it's fallback (SAB-121): what the rules on the phone can't read goes to a
 * small model with the user's own names; its answer is checked against their ids
 * and never saved here. The model is a stand-in: the tests never reach Cloudflare.
 */

const TZ = "Asia/Colombo";
const today = () => todayIn(TZ, Date.now());

async function setUp() {
  const u = await signIn("second");
  for (const t of [
    "spend",
    "income",
    "commitment",
    "person_debt",
    "cycle",
    "settings",
    "place",
    "pot",
    "card",
  ])
    await env.DB.prepare(`delete from "${t}" where user_id = ?`).bind(u.id).run();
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
  const ids = {
    wallet: crypto.randomUUID(),
    groc: crypto.randomUUID(),
    visa: crypto.randomUUID(),
    rent: crypto.randomUUID(),
    kasun: crypto.randomUUID(),
  };
  await env.DB.batch([
    env.DB.prepare(
      "insert into place (id, user_id, name, currency, kind, sort_order, archived, created_at, updated_at) values (?, ?, 'Wallet', 'LKR', 'spending', 0, 0, ?, ?)",
    ).bind(ids.wallet, u.id, now, now),
    env.DB.prepare(
      "insert into pot (id, user_id, name, currency, usual_amount_minor, archived, created_at, updated_at) values (?, ?, 'Groceries', 'LKR', 1800000, 0, ?, ?)",
    ).bind(ids.groc, u.id, now, now),
    env.DB.prepare(
      "insert into card (id, user_id, name, currency, archived, created_at, updated_at) values (?, ?, 'Visa', 'LKR', 0, ?, ?)",
    ).bind(ids.visa, u.id, now, now),
    env.DB.prepare(
      "insert into commitment (id, user_id, cycle_id, name, kind, currency, planned_minor, due_on, state, created_at, updated_at) values (?, ?, ?, 'Rent', 'bill', 'LKR', 4500000, ?, 'open', ?, ?)",
    ).bind(ids.rent, u.id, cycleId, today(), now, now),
    env.DB.prepare(
      "insert into person_debt (id, user_id, cycle_id, person_name, direction, currency, amount_minor, made_on, created_at, updated_at) values (?, ?, ?, 'Kasun', 'lent', 'LKR', 500000, ?, ?, ?)",
    ).bind(ids.kasun, u.id, cycleId, today(), now, now),
  ]);
  return { ...u, ids };
}

/** The stand-in model: gives `answer` (or throws it), and keeps what it was asked. */
function model(answer: unknown) {
  const asked: { system: string; user: string }[] = [];
  vi.spyOn(tellModel, "of").mockReturnValue({
    run: (async (_m: string, input: { messages: { content: string }[] }) => {
      asked.push({ system: input.messages[0]?.content ?? "", user: input.messages[1]?.content ?? "" });
      if (answer instanceof Error) throw answer;
      return { response: answer };
    }) as never,
  });
  return asked;
}

const tell = (text: string, cookie: string) =>
  call("/api/tell-it", { method: "POST", body: JSON.stringify({ text }) }, cookie);

afterEach(() => vi.restoreAllMocks());

describe("POST /api/tell-it", () => {
  it("turns the model's names into the user's own ids, with only their names in the ask", async () => {
    const u = await setUp();
    const asked = model({
      entries: [
        {
          kind: "spend",
          amount: "900",
          currency: "LKR",
          daysAgo: 0,
          pot: "Groceries",
          place: null,
          card: "Visa",
          note: "veg",
        },
        { kind: "gotBack", amount: "2000", currency: "LKR", daysAgo: 0, person: "kasun" },
      ],
    });
    const res = await tell("veg 900 on visa and kasun gave back 2k", u.cookie);
    expect(res.status).toBe(200);
    const body = await res.json<{ entries: Record<string, unknown>[] }>();
    expect(body.entries).toMatchObject([
      { kind: "spend", amountMinor: 90000, potId: u.ids.groc, cardId: u.ids.visa, note: "Veg" },
      { kind: "gotBack", amountMinor: 200000, personId: u.ids.kasun, on: today() },
    ]);
    expect(asked[0]?.system).toContain("Groceries (LKR)");
    expect(asked[0]?.system).toContain("Rent (LKR)");
    expect(asked[0]?.system).not.toContain(u.email);
    expect(asked[0]?.user).toBe("veg 900 on visa and kasun gave back 2k");
    // Nothing is saved.
    const spends = await env.DB.prepare("select count(*) as n from spend where user_id = ?")
      .bind(u.id)
      .first<{ n: number }>();
    expect(spends?.n).toBe(0);
  });

  it("refuses an answer naming something not theirs, or past the cycle", async () => {
    const u = await setUp();
    model({ entries: [{ kind: "spend", amount: "900", currency: "LKR", daysAgo: 0, pot: "Holidays" }] });
    expect((await tell("x", u.cookie)).status).toBe(502);
    model({ entries: [{ kind: "spend", amount: "900", currency: "LKR", daysAgo: 60 }] });
    expect((await tell("x", u.cookie)).status).toBe(502);
    model({ entries: [{ kind: "none", amount: null, currency: "LKR", daysAgo: 0 }] });
    expect((await tell("x", u.cookie)).status).toBe(502);
    model("not json");
    expect(await (await tell("x", u.cookie)).json()).toEqual({ error: "unread" });
  });

  it("says when the free daily allowance is used up, and when the server has no model", async () => {
    const u = await setUp();
    model(new Error("4006: you have used up your daily free allocation of 10,000 neurons"));
    const limit = await tell("x", u.cookie);
    expect(limit.status).toBe(429);
    expect(await limit.json()).toEqual({ error: "limit" });
    vi.spyOn(tellModel, "of").mockReturnValue(undefined);
    const none = await tell("x", u.cookie);
    expect(none.status).toBe(503);
    expect(await none.json()).toEqual({ error: "no_ai" });
  });

  it("checks the text", async () => {
    const u = await setUp();
    model({ entries: [] });
    expect((await tell("   ", u.cookie)).status).toBe(400);
    expect((await tell("x".repeat(301), u.cookie)).status).toBe(400);
  });
});
