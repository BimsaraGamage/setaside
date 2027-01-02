import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as z from "zod";
import { type FEEDBACK_STATUSES, feedback } from "./db/schema";
import { type Helper, hasHelper } from "./helper-check";
import { json } from "./json";
import { pushToDevices } from "./push/to-devices";
import type { PushMessage } from "./push/web-push";
import type { SignedIn } from "./user-check";

/**
 * The laptop helper (SAB-187, ADR 0009). Tell it keeps a sentence its rules can't read as an **ask**; a
 * service on the user's laptop takes it, reads it and answers. The answer only fills in cards: the user
 * saves them through the usual routes. Nothing here reads or writes a money table.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Readings asked for in any 24 hours, later rounds counted. */
export const MAX_READS_A_DAY = 40;
/** An ask, and everything in it, is removed this long after it was last sent. */
export const ASK_KEPT_MS = 7 * DAY;
/** A taken ask not answered by then may be taken again. */
export const CLAIM_MS = 5 * MINUTE;
/** Takes per reading; after the last one runs out the ask counts as failed. */
export const MAX_TRIES = 3;
/** Readings of one ask after the first: answers to its questions and corrections together. */
export const MAX_ROUNDS = 3;
const SEEN_EVERY_MS = MINUTE;
const BODY_MAX = 64 * 1024;

const id = z.uuid();
const name = z.string().min(1).max(120);
const day = z.iso.date();
const currency = z.string().regex(/^[A-Z]{3}$/);
const minor = z.number().int().nonnegative();
const named = z.strictObject({ id, name, currency });

/** What goes along with the words. Strict: anything more the phone sends is refused, so no balance slips in. */
const askData = z.strictObject({
  today: day,
  cycle: z.strictObject({ startedOn: day, endsOn: day }),
  spendingCurrency: currency,
  places: z.array(named).max(50),
  cards: z.array(named.extend({ endsWith: z.string().max(8).nullish() })).max(50),
  pots: z.array(named).max(100),
  people: z.array(named.extend({ direction: z.enum(["lent", "borrowed"]), leftMinor: minor })).max(100),
  openBills: z.array(named.extend({ leftMinor: minor, dueOn: day.nullish() })).max(100),
  recent: z
    .array(
      z.strictObject({
        id,
        kind: z.string().min(1).max(20),
        note: z.string().max(200).nullish(),
        /** Below zero: a refund. */
        amountMinor: z.number().int(),
        currency,
        on: day,
        at: z.string().max(5).nullish(),
        potId: id.nullish(),
        placeId: id.nullish(),
        /** Of a move (SAB-203): out of `placeId`, into this one. */
        toPlaceId: id.nullish(),
        cardId: id.nullish(),
      }),
    )
    .max(100),
});
export type AskData = z.output<typeof askData>;

const ENTRY_KINDS = [
  "spend",
  "payment",
  "income",
  "lent",
  "borrowed",
  "gotBack",
  "paidBack",
  "move",
  "pot",
  "savings",
  "changeSpend",
] as const;

const line = z.string().trim().min(1).max(300);
const entry = z.strictObject({
  kind: z.enum(ENTRY_KINDS),
  amountMinor: z.number().int().positive().nullable(),
  currency,
  on: day,
  dueOn: day.nullable(),
  note: z.string().max(200).nullable(),
  potId: id.nullable(),
  placeId: id.nullable(),
  toPlaceId: id.nullable(),
  cardId: id.nullable(),
  personId: id.nullable(),
  personName: name.nullable(),
  spendId: id.nullable(),
  commitmentId: id.nullable(),
  /** `pot`: its amount is set, or this much is added. `savings`: put in or taken out. Null on every other kind. */
  way: z.enum(["set", "add", "putIn", "takeOut"]).nullable().default(null),
  /** `move` of another currency into the spending one: the amount got, in the spending currency (SAB-197). */
  gotMinor: z.number().int().positive().nullable().default(null),
  /** He said no place (SAB-219): `placeId` is null and the usual one is not used. */
  noPlace: z.boolean().default(false),
  /** The recent entry it looks the same as. */
  sameAs: id.nullable(),
  /** Fields to mark `?` on the card. */
  unsure: z.array(z.string().max(20)).max(12),
});
const WAYS: Partial<Record<(typeof ENTRY_KINDS)[number], string[]>> = {
  pot: ["set", "add"],
  savings: ["putIn", "takeOut"],
};
/** The kinds that use the usual place when none is said, or name one. */
const NO_PLACE_KINDS: string[] = [
  "spend",
  "payment",
  "income",
  "lent",
  "borrowed",
  "gotBack",
  "paidBack",
  "savings",
];
/** Only for the helper's answers: a card says which way when its kind has two, and never else. */
const answerEntry = entry
  .refine((e) => (WAYS[e.kind] ? WAYS[e.kind]?.includes(e.way ?? "") : e.way === null))
  .refine((e) => e.gotMinor === null || (e.kind === "move" && e.amountMinor !== null))
  .refine((e) => !e.noPlace || (NO_PLACE_KINDS.includes(e.kind) && !e.placeId && !e.cardId));

const helperAnswer = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("cards"), say: line, entries: z.array(answerEntry).min(1).max(10) }),
  z.strictObject({
    kind: z.literal("question"),
    question: line,
    options: z.array(z.string().trim().min(1).max(120)).min(2).max(4),
  }),
  /** Setaside has no way to do it yet. */
  z.strictObject({ kind: z.literal("cant"), say: line }),
  /** Not read, or the laptop's own checks refused what it read: the form opens, the last answer stays. */
  z.strictObject({ kind: z.literal("form") }),
]);

/**
 * A card as the phone gets it. Its own id (and the second id some forms need) is made once, when the answer
 * comes in, so saving a card twice, also after closing the app, saves it once.
 */
const card = entry.extend({ id, otherId: id });
export type HelperCard = z.output<typeof card>;
export type HelperAnswer =
  | { kind: "cards"; say: string }
  | { kind: "question"; question: string; options: string[] }
  | { kind: "cant"; say: string };

const words = z.string().trim().min(1).max(1600);
const newAsk = z.strictObject({
  id,
  text: words,
  data: askData,
  /** "Not right?" on cards the phone's own rules read: those cards, which are saved, and what is wrong. */
  misread: z
    .strictObject({ cards: z.array(card).min(1).max(10), saved: z.array(id).max(10), words })
    .optional(),
});
const newRound = z.strictObject({
  /** The number this round gets, 1 to 3, so the same one sent twice counts once. */
  round: z.number().int().min(1),
  kind: z.enum(["answer", "correction"]),
  words,
  /** Sent afresh: some cards may be entries by now. */
  data: askData,
});

interface Round {
  kind: "answer" | "correction";
  /** The question an answer is to. */
  question: string | null;
  words: string;
  at: number;
  /** A correction: the cards it was about, so the phone can say what changed. Not sent to the laptop. */
  was?: HelperCard[];
}

interface AskRow {
  id: string;
  state: "waiting" | "reading" | "answered" | "failed" | "closed";
  text: string;
  data: string;
  rounds: string;
  answer: string | null;
  answerRound: number | null;
  cards: string;
  saved: string;
  claim: string | null;
  askedAt: number;
  filed: string | null;
}
/** Where the feedback about an ask is (`feedback.status`), with the feedback job's reply. */
type Filed = { status: (typeof FEEDBACK_STATUSES)[number]; reply: string | null };

const list = <T>(s: string) => JSON.parse(s) as T[];
const answerOf = (s: string | null) => (s ? (JSON.parse(s) as HelperAnswer) : null);
const tooBig = bodyLimit({ maxSize: BODY_MAX, onError: (c) => c.json({ error: "too_big" as const }, 413) });

/** Every id an entry names is one its ask carried, in the right list. */
function idsFit(entries: z.output<typeof entry>[], data: AskData): boolean {
  const has = (rows: { id: string }[], x: string | null) => x === null || rows.some((r) => r.id === x);
  return entries.every(
    (e) =>
      has(data.pots, e.potId) &&
      has(data.places, e.placeId) &&
      has(data.places, e.toPlaceId) &&
      has(data.cards, e.cardId) &&
      has(data.people, e.personId) &&
      has(data.recent, e.spendId) &&
      has(data.openBills, e.commitmentId) &&
      has(data.recent, e.sameAs),
  );
}

/** The phone alert when an answer is in. Shown on a locked phone, so nothing he said or owns is in it. */
export function answerMessage(askId: string, kind: "cards" | "question" | "cant" | "form"): PushMessage {
  const body = {
    cards: "Your laptop has read it. Check it, then save.",
    question: "Your laptop has a question about it.",
    cant: "Setaside can't do that yet. Your words are kept.",
    form: "Your laptop could not read it. Your words are kept.",
  }[kind];
  return { title: "Tell it", body, url: `/?told=${askId}`, tag: `told-${askId}` };
}

/**
 * What the laptop could not do, or read wrong, goes in as feedback (as Tell it's own misses do), so it is built or
 * fixed. Once per ask: the feedback has the ask's id. Digits go in as 9. Best effort: the ask never waits on it.
 */
async function fileMiss(d1: D1Database, userId: string, askId: string, what: string, words: string[]) {
  const now = Date.now();
  const text = [`Tell it: ${what}`, ...words.map((w) => `"${w.slice(0, 1000)}"`)]
    .join("\n")
    .replace(/\p{Nd}/gu, "9");
  const context = JSON.stringify({ from: "tell-it", helper: true, sentAt: new Date(now).toISOString() });
  await drizzle(d1)
    .insert(feedback)
    .values({ id: askId, userId, kind: "problem", text, context, trail: "[]" })
    .onConflictDoNothing()
    .catch(() => null);
}

/** Readings the user ?1 asked for after ?2. */
const READS = `(select count(*) from helper_ask h, json_each(h.reads) r where h.user_id = ?1 and r.value > ?2)`;
/** The state as the phone sees it: a reading taken too often, and never answered, has failed. ?3 is now - CLAIM_MS. */
const STATE = `case when state = 'reading' and tries >= ${MAX_TRIES} and claimed_at <= ?3 then 'failed' else state end`;
const CLEARED =
  "text = null, data = null, rounds = '[]', answer = null, answer_round = null, cards = '[]', saved = '[]'";

/** The phone's side, behind the user check: ask, read the answers, go round again, mark saved, remove. */
export const helperAsks = new Hono<SignedIn>()
  .use("/helper-asks", hasHelper)
  .use("/helper-asks/*", hasHelper)
  .get("/helper-asks", async (c) => {
    const { db, userId } = c.var;
    const d1 = db.$client;
    const now = Date.now();
    const [asksR, helperR, readsR] = await d1.batch([
      d1
        .prepare(
          `select id, ${STATE} as state, text, rounds, answer, answer_round as answerRound, cards, saved,
              asked_at as askedAt, (select json_object('status', f.status, 'reply', f.reply) from feedback f
                where f.id = helper_ask.id and f.user_id = ?1) as filed
            from helper_ask where user_id = ?1 and state <> 'closed' and asked_at > ?2 order by asked_at desc, id`,
        )
        .bind(userId, now - ASK_KEPT_MS, now - CLAIM_MS),
      d1
        .prepare(
          "select last_seen_at as lastSeenAt, waits_until as waitsUntil from helper_key where user_id = ?1",
        )
        .bind(userId),
      d1.prepare(`select ${READS} as n`).bind(userId, now - DAY),
    ]);
    const helper = helperR?.results[0] as
      | { lastSeenAt: number | null; waitsUntil: number | null }
      | undefined;
    const reads = (readsR?.results[0] as { n: number } | undefined)?.n ?? 0;
    const waitsUntil = helper?.waitsUntil ?? null;
    return c.json({
      asks: ((asksR?.results ?? []) as unknown as AskRow[]).map((a) => {
        const rounds = list<Round>(a.rounds);
        return {
          id: a.id,
          text: a.text,
          askedAt: a.askedAt,
          state: a.state,
          rounds,
          roundsLeft: MAX_ROUNDS - rounds.length,
          answer: answerOf(a.answer),
          answerRound: a.answerRound,
          cards: list<HelperCard>(a.cards),
          savedIds: list<HelperCard>(a.saved).map((s) => s.id),
          /** Filed as feedback (it can't be done yet, or was read wrong): how that is going. */
          filed: a.filed ? (JSON.parse(a.filed) as Filed) : null,
        };
      }),
      helper: {
        lastSeenAt: helper?.lastSeenAt ?? null,
        waitsUntil: waitsUntil !== null && waitsUntil > now ? waitsUntil : null,
      },
      readsLeft: Math.max(0, MAX_READS_A_DAY - reads),
    });
  })
  .post("/helper-asks", tooBig, json(newAsk), async (c) => {
    const { db, userId } = c.var;
    const d1 = db.$client;
    const { id: askId, text, data, misread } = c.req.valid("json");
    const now = Date.now();
    if (misread && !idsFit(misread.cards, data)) return c.json({ error: "unknown_id" as const }, 400);
    const rounds: Round[] = misread
      ? [{ kind: "correction", question: null, words: misread.words, at: now, was: misread.cards }]
      : [];
    const cards = misread?.cards ?? [];
    // The daily limit is checked in the insert itself, so two asks at once can't both take the last one.
    const made = await d1
      .prepare(
        `insert into helper_ask (id, user_id, state, text, data, rounds, cards, saved, reads, asked_at,
            created_at, updated_at)
          select ?3, ?1, 'waiting', ?4, ?5, ?6, ?7, ?8, json_array(?9), ?9, ?9, ?9
          where ${READS} < ${MAX_READS_A_DAY}
          on conflict (id) do nothing returning id`,
      )
      .bind(
        userId,
        now - DAY,
        askId,
        text,
        JSON.stringify(data),
        JSON.stringify(rounds),
        JSON.stringify(cards),
        JSON.stringify(cards.filter((e) => misread?.saved.includes(e.id))),
        now,
      )
      .first();
    if (made) {
      if (misread) await fileMiss(d1, userId, askId, "read this wrong", [text, misread.words]);
      return c.json({ ok: true as const }, 201);
    }
    const had = await d1
      .prepare("select user_id as userId from helper_ask where id = ?1")
      .bind(askId)
      .first<{ userId: string }>();
    // Sent again after a lost answer: kept once.
    if (had?.userId === userId) return c.json({ ok: true as const, already: true as const });
    if (had) return c.json({ error: "id_taken" as const }, 409);
    return c.json({ error: "day_used" as const }, 429);
  })
  // Round again: his answer to its question, or what was wrong. The last answer stays until the next one comes.
  .post("/helper-asks/:id/rounds", tooBig, json(newRound), async (c) => {
    const { db, userId } = c.var;
    const d1 = db.$client;
    const askId = c.req.param("id");
    const { round, kind, words: said, data } = c.req.valid("json");
    const now = Date.now();
    const ask = await d1
      .prepare(
        `select ${STATE} as state, text, rounds, answer, cards from helper_ask
          where user_id = ?1 and id = ?2 and state <> 'closed' and asked_at > ?4`,
      )
      .bind(userId, askId, now - CLAIM_MS, now - ASK_KEPT_MS)
      .first<Pick<AskRow, "state" | "text" | "rounds" | "answer" | "cards">>();
    if (!ask) return c.json({ error: "not_found" as const }, 404);
    const rounds = list<Round>(ask.rounds);
    const last = rounds.at(-1);
    if (rounds.length === round && last?.words === said && last.kind === kind)
      return c.json({ ok: true as const, already: true as const });
    if (rounds.length >= MAX_ROUNDS) return c.json({ error: "rounds_used" as const }, 409);
    if ((ask.state !== "answered" && ask.state !== "failed") || round !== rounds.length + 1)
      return c.json({ error: "changed" as const }, 409);
    let question: string | null = null;
    if (kind === "answer") {
      const answer = answerOf(ask.answer);
      if (ask.state !== "answered" || answer?.kind !== "question" || !answer.options.includes(said))
        return c.json({ error: "bad_request" as const }, 400);
      question = answer.question;
    }
    const was = kind === "correction" ? { was: list<HelperCard>(ask.cards) } : {};
    const next: Round[] = [...rounds, { kind, question, words: said, at: now, ...was }];
    // Only from the rounds just read: of two sent at once, one goes in.
    const sent = await d1
      .prepare(
        `update helper_ask set state = 'waiting', rounds = ?4, data = ?5, reads = json_insert(reads, '$[#]', ?6),
            claim = null, claimed_at = null, tries = 0, asked_at = ?6, updated_at = ?6
          where user_id = ?1 and id = ?3 and state <> 'closed' and rounds = ?7
            and ${READS} < ${MAX_READS_A_DAY} returning id`,
      )
      .bind(userId, now - DAY, askId, JSON.stringify(next), JSON.stringify(data), now, ask.rounds)
      .first();
    if (sent) {
      if (kind === "correction")
        await fileMiss(d1, userId, askId, "your laptop read this wrong", [ask.text, said]);
      return c.json({ ok: true as const });
    }
    const reads = await d1
      .prepare(`select ${READS} as n`)
      .bind(userId, now - DAY)
      .first<number>("n");
    return (reads ?? 0) >= MAX_READS_A_DAY
      ? c.json({ error: "day_used" as const }, 429)
      : c.json({ error: "changed" as const }, 409);
  })
  // Cards the phone has saved. When that was all of them, the words and names go at once.
  .post("/helper-asks/:id/saved", json(z.strictObject({ ids: z.array(id).min(1).max(10) })), async (c) => {
    const { db, userId } = c.var;
    const d1 = db.$client;
    const askId = c.req.param("id");
    const { ids } = c.req.valid("json");
    const now = Date.now();
    const ask = await d1
      .prepare("select state, cards, saved from helper_ask where user_id = ?1 and id = ?2")
      .bind(userId, askId)
      .first<Pick<AskRow, "state" | "cards" | "saved">>();
    if (!ask) return c.json({ error: "not_found" as const }, 404);
    if (ask.state === "closed") return c.json({ ok: true as const, closed: true });
    const known = new Set([...list<HelperCard>(ask.cards), ...list<HelperCard>(ask.saved)].map((e) => e.id));
    if (!ids.every((x) => known.has(x))) return c.json({ error: "unknown_card" as const }, 400);
    const [, closedR] = await d1.batch([
      // Added in the database, so two cards marked at once are both kept. A reading under way does not know of
      // this card and would offer it again: it goes back to be taken afresh.
      d1
        .prepare(
          `update helper_ask set
              saved = (select json_group_array(json(value)) from (
                select value from json_each(helper_ask.saved)
                union select value from json_each(helper_ask.cards)
                  where json_extract(value, '$.id') in (select value from json_each(?3)))),
              tries = case when state = 'reading' then max(tries - 1, 0) else tries end,
              claim = case when state = 'reading' then null else claim end,
              claimed_at = case when state = 'reading' then null else claimed_at end,
              state = case when state = 'reading' then 'waiting' else state end,
              updated_at = ?4
            where user_id = ?1 and id = ?2 and state <> 'closed'`,
        )
        .bind(userId, askId, JSON.stringify(ids), now),
      d1
        .prepare(
          `update helper_ask set state = 'closed', ${CLEARED}, claim = null, claimed_at = null
            where user_id = ?1 and id = ?2 and state = 'answered' and json_extract(answer, '$.kind') = 'cards'
              and not exists (select 1 from json_each(helper_ask.cards) k
                where json_extract(k.value, '$.id') not in
                  (select json_extract(s.value, '$.id') from json_each(helper_ask.saved) s))
            returning id`,
        )
        .bind(userId, askId),
    ]);
    return c.json({ ok: true as const, closed: (closedR?.results.length ?? 0) > 0 });
  })
  // To drop it: the words and names go at once.
  .delete("/helper-asks/:id", async (c) => {
    const { db, userId } = c.var;
    const gone = await db.$client
      .prepare(
        `update helper_ask set state = 'closed', ${CLEARED}, claim = null, claimed_at = null, updated_at = ?3
          where user_id = ?1 and id = ?2 and state <> 'closed' returning id`,
      )
      .bind(userId, c.req.param("id"), Date.now())
      .first();
    if (!gone) return c.json({ error: "not_found" as const }, 404);
    return c.json({ ok: true as const });
  });

const SEEN = `update helper_key set last_seen_at = ?2, waits_until = ?3, updated_at = ?2
  where user_id = ?1 and (last_seen_at is null or last_seen_at <= ?4 or waits_until is not ?3)`;

/** The laptop's side, behind the helper check: take one ask, answer it, say it is there. */
export const helperRoutes = new Hono<Helper>()
  /** The oldest ask, held for `CLAIM_MS`. With none waiting this writes nothing but "last seen", once a minute. */
  .post("/take", async (c) => {
    const d1 = c.env.DB;
    const userId = c.var.helperUserId;
    const now = Date.now();
    const claim = crypto.randomUUID();
    const [, takenR] = await d1.batch([
      d1.prepare(SEEN).bind(userId, now, null, now - SEEN_EVERY_MS),
      d1
        .prepare(
          `update helper_ask set state = 'reading', claim = ?2, claimed_at = ?3, tries = tries + 1, updated_at = ?3
            where id = (select id from helper_ask where user_id = ?1 and asked_at > ?4 and tries < ${MAX_TRIES}
                and (state = 'waiting' or (state = 'reading' and claimed_at <= ?5))
              order by asked_at, id limit 1)
            returning id, text, data, rounds, answer, cards, saved`,
        )
        .bind(userId, claim, now, now - ASK_KEPT_MS, now - CLAIM_MS),
    ]);
    const row = takenR?.results[0] as unknown as AskRow | undefined;
    if (!row) return c.json({ ask: null });
    const rounds = list<Round>(row.rounds);
    return c.json({
      ask: {
        id: row.id,
        claim,
        /** The round to read; its number goes back with the answer. */
        round: rounds.length,
        text: row.text,
        data: JSON.parse(row.data) as AskData,
        rounds: rounds.map(({ was: _, ...r }) => r),
        /** What the last reading offered, and which cards are saved: not to be offered again. */
        lastAnswer: answerOf(row.answer),
        lastCards: list<HelperCard>(row.cards),
        saved: list<HelperCard>(row.saved),
      },
    });
  })
  .post(
    "/asks/:id/answer",
    tooBig,
    json(z.strictObject({ claim: id, round: z.number().int().nonnegative(), answer: helperAnswer })),
    async (c) => {
      const d1 = c.env.DB;
      const userId = c.var.helperUserId;
      const askId = c.req.param("id");
      const { claim, round, answer } = c.req.valid("json");
      const ask = await d1
        .prepare(
          `select state, claim, text, data, rounds from helper_ask
            where user_id = ?1 and id = ?2 and state <> 'closed'`,
        )
        .bind(userId, askId)
        .first<Pick<AskRow, "state" | "claim" | "text" | "data" | "rounds">>();
      if (!ask) return c.json({ error: "not_held" as const }, 409);
      const rounds = list<Round>(ask.rounds);
      if (rounds.length !== round) return c.json({ error: "old_round" as const }, 409);
      // Taken again after the hold ran out, or a card was saved meanwhile.
      if (ask.claim !== claim) return c.json({ error: "not_held" as const }, 409);
      if (ask.state !== "reading") return c.json({ ok: true as const, already: true as const });
      // With no round left he could not answer it.
      if (answer.kind === "question" && rounds.length >= MAX_ROUNDS)
        return c.json({ error: "too_many_questions" as const }, 400);
      if (answer.kind === "cards" && !idsFit(answer.entries, JSON.parse(ask.data) as AskData))
        return c.json({ error: "unknown_id" as const }, 400);
      const cards =
        answer.kind === "cards"
          ? answer.entries.map((e) => ({ ...e, id: crypto.randomUUID(), otherId: crypto.randomUUID() }))
          : null;
      const kept: HelperAnswer | null =
        answer.kind === "form" ? null : answer.kind === "cards" ? { kind: "cards", say: answer.say } : answer;
      const done = await d1
        .prepare(
          `update helper_ask set state = ?4, answer = coalesce(?5, answer), cards = coalesce(?6, cards),
              answer_round = case when ?5 is null then answer_round else ?7 end, updated_at = ?8
            where user_id = ?1 and id = ?2 and claim = ?3 and state = 'reading' returning id`,
        )
        .bind(
          userId,
          askId,
          claim,
          kept ? "answered" : "failed",
          kept && JSON.stringify(kept),
          cards && JSON.stringify(cards),
          round,
          Date.now(),
        )
        .first();
      if (!done) return c.json({ error: "not_held" as const }, 409);
      if (answer.kind === "cant")
        await fileMiss(d1, userId, askId, "can't do this yet", [ask.text, answer.say]);
      if (answer.kind === "form")
        await fileMiss(d1, userId, askId, "your laptop couldn't read this", [ask.text]);
      // The answer is kept already: an alert that fails must not make the laptop send it again.
      await pushToDevices(c.env, d1, userId, answerMessage(askId, answer.kind)).catch(() => 0);
      return c.json({ ok: true as const });
    },
  )
  /**
   * There, but not taking: its Claude usage is used up until `waitsUntil`. With `claim` it gives back the ask it
   * holds, and that try is not counted.
   */
  .post(
    "/seen",
    json(z.strictObject({ waitsUntil: z.number().int().positive().nullable(), claim: id.optional() })),
    async (c) => {
      const d1 = c.env.DB;
      const userId = c.var.helperUserId;
      const { waitsUntil, claim } = c.req.valid("json");
      const now = Date.now();
      const writes = [d1.prepare(SEEN).bind(userId, now, waitsUntil, now - SEEN_EVERY_MS)];
      if (claim)
        writes.push(
          d1
            .prepare(
              `update helper_ask set state = 'waiting', claim = null, claimed_at = null, tries = max(tries - 1, 0),
                  updated_at = ?3
                where user_id = ?1 and claim = ?2 and state = 'reading'`,
            )
            .bind(userId, claim, now),
        );
      await d1.batch(writes);
      return c.json({ ok: true as const });
    },
  );

/** Removes asks last sent 7 days ago or more, answered or not (the reminder cron, every 15 minutes). */
export async function clearOldAsks(d1: D1Database, now: number): Promise<void> {
  await d1
    .prepare("delete from helper_ask where asked_at <= ?1")
    .bind(now - ASK_KEPT_MS)
    .run();
}
