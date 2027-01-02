import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashKey } from "../../src/worker/agent-check";
import {
  ASK_KEPT_MS,
  answerMessage,
  CLAIM_MS,
  clearOldAsks,
  MAX_READS_A_DAY,
} from "../../src/worker/helper-asks";
import { call, signIn } from "./helpers";
import { RFC } from "./push-phone";

/**
 * The laptop helper (SAB-187, ADR 0009): a sentence Tell it can't read is kept, a service on the laptop takes
 * it and answers. Its key takes one account's asks and answers them, and opens nothing else.
 */

const POT = crypto.randomUUID();
const PLACE = crypto.randomUUID();
const data = {
  today: "2026-11-12",
  cycle: { startedOn: "2026-10-25", endsOn: "2026-11-25" },
  spendingCurrency: "LKR",
  places: [{ id: PLACE, name: "Purse", currency: "LKR" }],
  cards: [],
  pots: [{ id: POT, name: "Fuel", currency: "LKR" }],
  people: [],
  openBills: [],
  recent: [],
};
const entry = {
  kind: "spend",
  amountMinor: 150_000,
  currency: "LKR",
  on: "2026-11-12",
  dueOn: null,
  note: "fuel",
  potId: POT as string | null,
  placeId: PLACE,
  toPlaceId: null,
  cardId: null,
  personId: null,
  personName: null,
  spendId: null,
  commitmentId: null,
  sameAs: null,
  unsure: [],
};
const cardsAnswer = {
  kind: "cards",
  say: "Two spends.",
  entries: [entry, { ...entry, amountMinor: 45_000 }],
};
const question = { kind: "question", question: "Which tea?", options: ["Friday", "Saturday"] };

interface Listed {
  asks: {
    id: string;
    text: string;
    state: string;
    rounds: { kind: string; question: string | null; words: string; at: number; was?: { id: string }[] }[];
    roundsLeft: number;
    answer: Record<string, unknown> | null;
    answerRound: number | null;
    cards: { id: string; otherId: string; amountMinor: number }[];
    savedIds: string[];
    filed: { status: string; reply: string | null } | null;
  }[];
  helper: { lastSeenAt: number | null; waitsUntil: number | null };
  readsLeft: number;
}
interface Taken {
  id: string;
  claim: string;
  round: number;
  text: string;
  data: typeof data;
  rounds: { words: string }[];
  lastAnswer: Record<string, unknown> | null;
  lastCards: { id: string }[];
  saved: { id: string }[];
}

async function setUp(user: "demo" | "second" = "second") {
  const u = await signIn(user);
  const key = `sa_helper_${crypto.randomUUID()}`;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("delete from helper_ask where user_id = ?").bind(u.id),
    env.DB.prepare("delete from helper_key where user_id = ?").bind(u.id),
    env.DB.prepare(
      "insert into helper_key (id, user_id, key_hash, created_at, updated_at) values (?, ?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), u.id, await hashKey(key), now, now),
  ]);
  const phone = (method: string, path: string, body?: unknown) =>
    call(`/api/helper-asks${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }, u.cookie);
  const laptop = (path: string, body: unknown = {}, k = key) =>
    call(`/api/helper${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: `Bearer ${k}` },
    });
  return {
    ...u,
    key,
    phone,
    laptop,
    ask: async (text = "1,500 fuel and 450 food", extra = {}) => {
      const id = crypto.randomUUID();
      const res = await phone("POST", "", { id, text, data, ...extra });
      expect(res.status).toBe(201);
      return id;
    },
    list: async () => (await phone("GET", "")).json<Listed>(),
    take: async () => (await (await laptop("/take")).json<{ ask: Taken | null }>()).ask,
    row: (id: string) => env.DB.prepare("select * from helper_ask where id = ?").bind(id).first(),
    set: (id: string, column: string, value: unknown) =>
      env.DB.prepare(`update helper_ask set ${column} = ? where id = ?`).bind(value, id).run(),
  };
}
type Me = Awaited<ReturnType<typeof setUp>>;

async function answered(me: Me, answer: unknown = cardsAnswer) {
  const t = (await me.take())!;
  const res = await me.laptop(`/asks/${t.id}/answer`, { claim: t.claim, round: t.round, answer });
  expect(res.status).toBe(200);
  return t;
}
const correct = (me: Me, id: string, round: number, words = "fuel was 1,600") =>
  me.phone("POST", `/${id}/rounds`, { round, kind: "correction", words, data });

let me: Me;
beforeEach(async () => {
  me = await setUp();
});

describe("the helper key", () => {
  it("is needed: without one, every route is 404, the laptop's too", async () => {
    const id = await me.ask();
    await env.DB.prepare("delete from helper_key where user_id = ?").bind(me.id).run();
    expect((await me.phone("GET", "")).status).toBe(404);
    expect((await me.phone("POST", "", { id: crypto.randomUUID(), text: "x", data })).status).toBe(404);
    expect((await correct(me, id, 1)).status).toBe(404);
    expect((await me.phone("POST", `/${id}/saved`, { ids: [id] })).status).toBe(404);
    expect((await me.phone("DELETE", `/${id}`)).status).toBe(404);
    const there = await call("/api/helper/take", { method: "POST", body: "{}" }, me.cookie);
    const nothing = await call("/api/no-such-part", { method: "POST", body: "{}" }, me.cookie);
    expect(there.status).toBe(404);
    expect(await there.text()).toBe(await nothing.text());
  });

  it("opens only the helper's part, and an agent key does not open that", async () => {
    const auth = { headers: { authorization: `Bearer ${me.key}` } };
    for (const path of ["/api/me", "/api/current", "/api/helper-asks", "/api/agent/choices", "/api/export"])
      expect((await call(path, auth)).status, path).toBe(401);
    expect((await me.laptop("/take", {}, "sa_agent_x")).status).toBe(401);
    expect((await me.laptop("/take", {}, "sa_helper_wrong")).status).toBe(401);
  });

  it("takes and answers only its own account's asks", async () => {
    const id = await me.ask();
    const t = (await me.take())!;
    const other = await setUp("demo");
    expect(await other.take()).toBeNull();
    const body = { claim: t.claim, round: 0, answer: cardsAnswer };
    expect((await other.laptop(`/asks/${id}/answer`, body)).status).toBe(409);
    await other.laptop("/seen", { waitsUntil: null, claim: t.claim });
    expect((await me.row(id))?.state).toBe("reading");
  });
});

describe("an ask", () => {
  it("is taken once, read and answered with cards that have their own ids", async () => {
    const id = await me.ask();
    const [a, b] = await Promise.all([me.take(), me.take()]);
    const t = (a ?? b)!;
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(t).toMatchObject({ id, round: 0, text: "1,500 fuel and 450 food", data, rounds: [], saved: [] });
    const body = { claim: t.claim, round: 0, answer: cardsAnswer };
    expect((await me.laptop(`/asks/${id}/answer`, body)).status).toBe(200);
    const [first] = (await me.list()).asks;
    expect(first).toMatchObject({
      state: "answered",
      answer: { kind: "cards", say: "Two spends." },
      answerRound: 0,
      roundsLeft: 3,
    });
    expect(first?.cards.map((c) => c.amountMinor)).toEqual([150_000, 45_000]);
    expect(new Set(first?.cards.flatMap((c) => [c.id, c.otherId])).size).toBe(4);
    // The same answer again (its reply was lost) keeps the ids.
    expect(await (await me.laptop(`/asks/${id}/answer`, body)).json()).toEqual({ ok: true, already: true });
    expect((await me.list()).asks[0]?.cards).toEqual(first?.cards);
  });

  it("sent twice is kept once; another account's id is refused", async () => {
    const id = await me.ask();
    const again = await me.phone("POST", "", { id, text: "again", data });
    expect(await again.json()).toEqual({ ok: true, already: true });
    const other = await setUp("demo");
    expect((await other.phone("POST", "", { id, text: "x", data })).status).toBe(409);
    expect((await me.list()).asks).toHaveLength(1);
  });

  it("hands on a move among the recent entries (SAB-203)", async () => {
    const moveIn = {
      id: crypto.randomUUID(),
      kind: "move",
      amountMinor: 500_000,
      currency: "LKR",
      on: "2026-11-12",
      placeId: PLACE,
      toPlaceId: crypto.randomUUID(),
    };
    await me.phone("POST", "", {
      id: crypto.randomUUID(),
      text: "x",
      data: { ...data, recent: [moveIn] },
    });
    expect((await me.take())?.data).toMatchObject({ recent: [moveIn] });
  });

  it("takes a refund among the recent entries, its amount below zero, and hands it on as it is", async () => {
    const refund = { id: crypto.randomUUID(), kind: "spend", note: "shoes back", currency: "LKR" };
    const recent = [{ ...refund, amountMinor: -50_000, on: "2026-11-11" }];
    const res = await me.phone("POST", "", {
      id: crypto.randomUUID(),
      text: "x",
      data: { ...data, recent },
    });
    expect(res.status).toBe(201);
    expect((await me.take())?.data).toMatchObject({ recent });
  });

  it("refuses anything more than the names it needs, and an answer naming an id it was not given", async () => {
    const withBalance = { ...data, places: [{ ...data.places[0], balanceMinor: 1 }] };
    const res = await me.phone("POST", "", { id: crypto.randomUUID(), text: "x", data: withBalance });
    expect(res.status).toBe(400);
    const id = await me.ask();
    const t = (await me.take())!;
    const answer = { ...cardsAnswer, entries: [{ ...entry, potId: crypto.randomUUID() }] };
    const bad = await me.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 0, answer });
    expect(await bad.json()).toEqual({ error: "unknown_id" });
    const many = { ...cardsAnswer, entries: Array(11).fill(entry) };
    expect((await me.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 0, answer: many })).status).toBe(
      400,
    );
  });

  it("takes dollars changed on a move with both amounts, and only there (SAB-197)", async () => {
    const id = await me.ask();
    const t = (await me.take())!;
    const send = (more: object) =>
      me.laptop(`/asks/${id}/answer`, {
        claim: t.claim,
        round: 0,
        answer: { ...cardsAnswer, entries: [{ ...entry, ...more }] },
      });
    for (const more of [
      { gotMinor: 500_000 },
      { kind: "move", amountMinor: null, gotMinor: 500_000 },
      { kind: "move", gotMinor: 0 },
    ])
      expect((await send(more)).status).toBe(400);
    expect((await send({ kind: "move", currency: "USD", gotMinor: 500_000 })).status).toBe(200);
    expect((await me.list()).asks[0]?.cards[0]).toMatchObject({ kind: "move", gotMinor: 500_000 });
  });

  it("takes no place said, only without a place or a card, and only where a place is used (SAB-219)", async () => {
    const id = await me.ask();
    const t = (await me.take())!;
    const send = (over: object) =>
      me.laptop(`/asks/${id}/answer`, {
        claim: t.claim,
        round: 0,
        answer: { ...cardsAnswer, entries: [{ ...entry, placeId: null, cardId: null, ...over }] },
      });
    expect((await send({ kind: "pot", way: "add", noPlace: true })).status).toBe(400);
    expect((await send({ placeId: entry.placeId ?? "x", noPlace: true })).status).toBe(400);
    expect((await send({ noPlace: true })).status).toBe(200);
    expect((await me.list()).asks[0]?.cards[0]).toMatchObject({ placeId: null, noPlace: true });
  });

  it("says which way for a pot and savings, and only for those", async () => {
    const id = await me.ask();
    const t = (await me.take())!;
    const send = (over: object) =>
      me.laptop(`/asks/${id}/answer`, {
        claim: t.claim,
        round: 0,
        answer: { ...cardsAnswer, entries: [{ ...entry, ...over }] },
      });
    for (const bad of [
      { kind: "pot" },
      { kind: "pot", way: "putIn" },
      { kind: "savings", way: "add" },
      { way: "set" },
    ])
      expect((await send(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await send({ kind: "pot", way: "add" })).status).toBe(200);
    expect((await me.list()).asks[0]?.cards[0]).toMatchObject({ kind: "pot", way: "add" });
  });

  it("can be taken again when the hold runs out, and fails after three", async () => {
    const id = await me.ask();
    const t = (await me.take())!;
    expect(await me.take()).toBeNull();
    await me.set(id, "claimed_at", Date.now() - CLAIM_MS);
    const t2 = (await me.take())!;
    const late = await me.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 0, answer: cardsAnswer });
    expect(await late.json()).toEqual({ error: "not_held" });
    expect(t2.claim).not.toBe(t.claim);
    await me.set(id, "claimed_at", Date.now() - CLAIM_MS);
    expect(await me.take()).not.toBeNull();
    await me.set(id, "claimed_at", Date.now() - CLAIM_MS);
    expect(await me.take()).toBeNull();
    expect((await me.list()).asks[0]?.state).toBe("failed");
  });

  it("only 40 readings a day, later rounds counted, removed ones too", async () => {
    const id = await me.ask();
    await answered(me);
    const now = Date.now();
    await me.set(id, "reads", JSON.stringify(Array(MAX_READS_A_DAY - 1).fill(now)));
    expect((await me.list()).readsLeft).toBe(1);
    const both = await Promise.all(
      ["a", "b"].map((text) => me.phone("POST", "", { id: crypto.randomUUID(), text, data })),
    );
    expect(both.map((r) => r.status).sort()).toEqual([201, 429]);
    expect(await (await correct(me, id, 1)).json()).toEqual({ error: "day_used" });
    await me.phone("DELETE", `/${id}`);
    expect((await me.list()).readsLeft).toBe(0);
    await me.set(id, "reads", JSON.stringify([now - 86_400_001]));
    expect((await me.list()).readsLeft).toBe(MAX_READS_A_DAY - 1);
  });

  it("removed: words, names and answer are gone at once", async () => {
    const id = await me.ask();
    await answered(me);
    expect((await me.phone("DELETE", `/${id}`)).status).toBe(200);
    expect(await me.row(id)).toMatchObject({
      state: "closed",
      text: null,
      data: null,
      answer: null,
      rounds: "[]",
      cards: "[]",
      saved: "[]",
    });
    expect((await me.list()).asks).toEqual([]);
    expect((await me.phone("DELETE", `/${id}`)).status).toBe(404);
  });

  it("goes after 7 days, and is not shown or taken from then on", async () => {
    const id = await me.ask();
    const fresh = await me.ask("tea 100");
    const now = Date.now();
    await me.set(id, "asked_at", now - ASK_KEPT_MS);
    expect((await me.list()).asks.map((a) => a.id)).toEqual([fresh]);
    expect((await me.take())?.id).toBe(fresh);
    await clearOldAsks(env.DB, now);
    expect(await me.row(id)).toBeNull();
    expect(await me.row(fresh)).not.toBeNull();
  });
});

describe("round again", () => {
  it("his answer to the question goes back with the first words, and the last answer stays", async () => {
    const id = await me.ask("change tea to 200");
    await answered(me, question);
    const send = (words: string) =>
      me.phone("POST", `/${id}/rounds`, { round: 1, kind: "answer", words, data });
    expect((await send("Sunday")).status).toBe(400);
    expect((await send("Friday")).status).toBe(200);
    expect(await (await send("Friday")).json()).toEqual({ ok: true, already: true });
    expect((await me.list()).asks[0]).toMatchObject({ state: "waiting", answer: question, answerRound: 0 });
    expect(await me.take()).toMatchObject({
      round: 1,
      text: "change tea to 200",
      rounds: [{ kind: "answer", question: "Which tea?", words: "Friday" }],
      lastAnswer: question,
    });
  });

  it("a correction is read with the last cards; an answer for an older round is refused", async () => {
    const id = await me.ask();
    const t = await answered(me);
    const before = (await me.list()).asks[0]!;
    expect((await correct(me, id, 1)).status).toBe(200);
    expect((await me.list()).asks[0]).toMatchObject({ state: "waiting", cards: before.cards, roundsLeft: 2 });
    const t2 = (await me.take())!;
    expect(t2.lastCards).toEqual(before.cards);
    const old = await me.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 0, answer: cardsAnswer });
    expect(await old.json()).toEqual({ error: "old_round" });
    // Not while it is being read.
    expect(await (await correct(me, id, 2, "more")).json()).toEqual({ error: "changed" });
  });

  it("a correction keeps the cards it was about, for the phone only", async () => {
    const id = await me.ask();
    await answered(me);
    const before = (await me.list()).asks[0]?.cards;
    await correct(me, id, 1);
    const t = await answered(me);
    expect(t.rounds[0]).not.toHaveProperty("was");
    const [ask] = (await me.list()).asks;
    expect(ask?.rounds[0]?.was).toEqual(before);
    expect(ask?.cards).not.toEqual(before);
  });

  it("at most 3 rounds, both kinds together, and no question with none left", async () => {
    const id = await me.ask();
    await answered(me, question);
    await me.phone("POST", `/${id}/rounds`, { round: 1, kind: "answer", words: "Friday", data });
    for (const round of [2, 3]) {
      await answered(me);
      expect((await correct(me, id, round, `wrong ${round}`)).status).toBe(200);
    }
    const t = (await me.take())!;
    const asks = await me.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 3, answer: question });
    expect(await asks.json()).toEqual({ error: "too_many_questions" });
    await me.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 3, answer: cardsAnswer });
    const fourth = await correct(me, id, 4);
    expect(fourth.status).toBe(409);
    expect(await fourth.json()).toEqual({ error: "rounds_used" });
  });

  it("not read: failed, with the last cards kept for the form, and it can be sent again", async () => {
    const id = await me.ask();
    await answered(me);
    await correct(me, id, 1);
    await answered(me, { kind: "form" });
    const [a] = (await me.list()).asks;
    expect(a).toMatchObject({ state: "failed", answerRound: 0, answer: { kind: "cards" } });
    expect(a?.cards).toHaveLength(2);
    expect((await correct(me, id, 2, "fuel 1,600")).status).toBe(200);
  });

  it("cards the phone's own rules read can start one, as its first correction", async () => {
    const card = { ...entry, id: crypto.randomUUID(), otherId: crypto.randomUUID() };
    const second = { ...card, id: crypto.randomUUID() };
    await me.ask("fuel 1,500", {
      misread: { cards: [card, second], saved: [second.id], words: "that was yesterday" },
    });
    expect(await me.take()).toMatchObject({
      round: 1,
      rounds: [{ kind: "correction", words: "that was yesterday" }],
      lastCards: [card, second],
      saved: [second],
    });
    expect((await me.list()).asks[0]?.roundsLeft).toBe(2);
  });
});

describe("filed as feedback by itself", () => {
  const filed = (id: string) =>
    env.DB.prepare("select user_id as userId, text from feedback where id = ?").bind(id).all<{
      userId: string;
      text: string;
    }>();

  it("what can't be done yet and what could not be read, digits hidden", async () => {
    const u = await setUp();
    const id = await u.ask("split my 4,500 internet bill in 3");
    const t = (await u.take())!;
    const answer = { kind: "cant", say: "Setaside can't split a bill into 3 parts yet." };
    expect((await u.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 0, answer })).status).toBe(200);
    expect((await filed(id)).results).toEqual([
      {
        userId: u.id,
        text: `Tell it: can't do this yet\n"split my 9,999 internet bill in 9"\n"Setaside can't split a bill into 9 parts yet."`,
      },
    ]);
    const form = await u.ask("blah 12");
    const f = (await u.take())!;
    await u.laptop(`/asks/${form}/answer`, { claim: f.claim, round: 0, answer: { kind: "form" } });
    expect((await filed(form)).results[0]?.text).toBe(`Tell it: your laptop couldn't read this\n"blah 99"`);
  });

  it("a misread once per ask, however often it is corrected; one read right not at all", async () => {
    const u = await setUp();
    const id = await u.ask("fuel 1500");
    const read = async (round: number) => {
      const t = (await u.take())!;
      await u.laptop(`/asks/${id}/answer`, { claim: t.claim, round, answer: cardsAnswer });
    };
    await read(0);
    expect((await filed(id)).results).toEqual([]);
    const wrong = (round: number, words: string) =>
      u.phone("POST", `/${id}/rounds`, { round, kind: "correction", words, data });
    expect((await wrong(1, "it was 1200")).status).toBe(200);
    await read(1);
    expect((await wrong(2, "no, food")).status).toBe(200);
    const { results } = await filed(id);
    expect(results.map((r) => r.text)).toEqual([
      `Tell it: your laptop read this wrong\n"fuel 9999"\n"it was 9999"`,
    ]);
  });

  it("the ask says how its feedback is going; one with none says nothing", async () => {
    const u = await setUp();
    const id = await u.ask("split my 4,500 internet bill in 3");
    const filedOf = async () => (await u.list()).asks.find((a) => a.id === id)?.filed;
    expect(await filedOf()).toBeNull();
    const t = (await u.take())!;
    const answer = { kind: "cant", say: "Setaside can't split a bill into parts yet." };
    await u.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 0, answer });
    expect(await filedOf()).toEqual({ status: "new", reply: null });
    await env.DB.prepare(
      "update feedback set status = 'planned', reply = 'Planned: split a bill' where id = ?",
    )
      .bind(id)
      .run();
    expect(await filedOf()).toEqual({ status: "planned", reply: "Planned: split a bill" });
  });
});

describe("saved cards", () => {
  it("are told to the next reading; all saved clears the ask", async () => {
    const id = await me.ask();
    await answered(me);
    const [one, two] = (await me.list()).asks[0]!.cards;
    const saved = (ids: string[]) => me.phone("POST", `/${id}/saved`, { ids });
    expect(await (await saved([crypto.randomUUID()])).json()).toEqual({ error: "unknown_card" });
    expect(await (await saved([one!.id])).json()).toEqual({ ok: true, closed: false });
    expect((await me.list()).asks[0]?.savedIds).toEqual([one!.id]);
    await correct(me, id, 1);
    expect((await me.take())?.saved).toEqual([one]);
    // Saved while it is being read: that reading does not know, so it is taken afresh.
    expect((await saved([two!.id])).status).toBe(200);
    const t = (await me.take())!;
    expect(t.saved.map((s) => s.id).sort()).toEqual([one!.id, two!.id].sort());
    const last = { ...cardsAnswer, entries: [entry] };
    await me.laptop(`/asks/${id}/answer`, { claim: t.claim, round: 1, answer: last });
    const third = (await me.list()).asks[0]!.cards[0]!;
    expect(await (await saved([third.id])).json()).toEqual({ ok: true, closed: true });
    expect(await me.row(id)).toMatchObject({ state: "closed", text: null, data: null, saved: "[]" });
    expect(await (await saved([third.id])).json()).toEqual({ ok: true, closed: true });
  });

  it("two marked at once are both kept", async () => {
    const id = await me.ask();
    await answered(me);
    const ids = (await me.list()).asks[0]!.cards.map((c) => c.id);
    await Promise.all(ids.map((x) => me.phone("POST", `/${id}/saved`, { ids: [x] })));
    expect((await me.row(id))?.state).toBe("closed");
  });
});

describe("last seen", () => {
  it("is written at most once a minute, and an empty look writes nothing else", async () => {
    await me.take();
    const { lastSeenAt } = (await me.list()).helper;
    expect(lastSeenAt).toBeGreaterThan(Date.now() - 10_000);
    await env.DB.prepare("update helper_key set last_seen_at = ? where user_id = ?")
      .bind(lastSeenAt! - 30_000, me.id)
      .run();
    await me.take();
    expect((await me.list()).helper.lastSeenAt).toBe(lastSeenAt! - 30_000);
    await env.DB.prepare("update helper_key set last_seen_at = ? where user_id = ?")
      .bind(lastSeenAt! - 60_000, me.id)
      .run();
    await me.take();
    expect((await me.list()).helper.lastSeenAt).toBeGreaterThanOrEqual(lastSeenAt!);
  });

  it("usage used up is a wait, not a failed try, and ends with the next take", async () => {
    const id = await me.ask();
    const t = (await me.take())!;
    const until = Date.now() + 3_600_000;
    await me.laptop("/seen", { waitsUntil: until, claim: t.claim });
    expect((await me.list()).helper.waitsUntil).toBe(until);
    expect(await me.row(id)).toMatchObject({ state: "waiting", tries: 0 });
    expect((await me.take())?.id).toBe(id);
    expect((await me.list()).helper.waitsUntil).toBeNull();
  });
});

describe("the alert when an answer is in", () => {
  it("opens that ask and says nothing of what he told", () => {
    const id = crypto.randomUUID();
    for (const kind of ["cards", "question", "cant", "form"] as const) {
      const m = answerMessage(id, kind);
      expect(m.url).toBe(`/?told=${id}`);
      expect(m.tag).toBe(`told-${id}`);
      expect(m.body).not.toMatch(/\d/);
    }
  });

  describe("sent", () => {
    afterEach(() => vi.unstubAllGlobals());
    const device = async (cookie: string) => {
      const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
      const body = JSON.stringify({ endpoint, p256dh: RFC.uaPublic, auth: RFC.auth });
      expect((await call("/api/push-subscriptions", { method: "POST", body }, cookie)).status).toBe(201);
      return endpoint;
    };

    it("to his own devices only, once; a push service that is down does not lose the answer", async () => {
      await env.DB.prepare("delete from push_subscription").run();
      const mine = await device(me.cookie);
      const other = await signIn("demo");
      await device(other.cookie);
      const push = vi.fn(async (..._: unknown[]) => {
        throw new Error("down");
      });
      vi.stubGlobal("fetch", push);
      const id = await me.ask();
      const t = await answered(me);
      const body = { claim: t.claim, round: 0, answer: cardsAnswer };
      await me.laptop(`/asks/${id}/answer`, body);
      expect(push.mock.calls.map((c) => c[0])).toEqual([mine]);
      expect((await me.list()).asks[0]?.state).toBe("answered");
    });
  });
});
