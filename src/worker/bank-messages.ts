import { Hono } from "hono";
import * as z from "zod";
import {
  askAsTold,
  type BankReading,
  type DayEntry,
  type DayEvent,
  dayCheck,
  formatMoney,
  type InSpend,
  plainMessage,
  readBankMessage,
  sameSpend,
  timeIn,
  todayIn,
} from "../money";
import { json } from "./json";
import { pushToDevices } from "./push/to-devices";
import type { PushMessage } from "./push/web-push";
import type { SignedIn } from "./user-check";

/**
 * Bank messages to add (SAB-119, ADR 0008). The phone's SMS forwarder posts each bank SMS here
 * with an agent key. Setaside reads it into the spend it most likely is, keeps it as an event
 * for the Day check (the message itself is never kept: only its hash, the sender's name and the
 * reading), and pushes a notification asking him to add it as it is, change it, or skip it.
 */

/** Kind shown in the Day check, the same as the laptop sender's (SAB-117). */
export const BANK_KIND = "Bank message";
/** Messages to add shown at once on Today. */
export const MAX_ASKS = 20;

const stamp = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^\d{10,13}$/)
      .transform(Number),
  ])
  .nullish();

/** What the SMS forwarder sends (its default template); anything else in it is ignored. */
const forwarded = z.object({
  from: z.string().trim().min(1).max(60),
  text: z.string().trim().min(1).max(1600),
  sentStamp: stamp,
  receivedStamp: stamp,
});

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));

/** The event's ref: the laptop sender's (SAB-117), so one message is one event however it came. */
export async function messageRef(text: string): Promise<string> {
  return `msg-${hex(await sha256(plainMessage(text))).slice(0, 40)}`;
}

/**
 * The id of the spend a message's Add makes: a v4 UUID from `spend:<user>:<ref>`, so Add pressed twice
 * (app and notification) saves once. The user is always in it: spend ids are unique across users, so an
 * id anyone could work out from a message's text would let someone else take it first (his Add refused)
 * or test whether he got that message. Without a user it is the laptop sender's id (setaside-record),
 * which `laptopSameMessage` answers.
 */
export async function spendIdOf(ref: string, userId?: string): Promise<string> {
  const seed = userId ? `spend:${userId}:${ref}` : `spend:${ref}`;
  const b = new Uint8Array((await sha256(seed)).slice(0, 16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = hex(b.buffer);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A message to add as the app and the notification show it. */
export interface BankAsk {
  eventId: string;
  day: string;
  at: string | null;
  title: string;
  amountMinor: number;
  currency: string;
  /** The spend Add saves (through the usual spend route). */
  spend: {
    id: string;
    spentOn: string;
    spentAt: string | null;
    amountMinor: number;
    note: string | null;
    placeId: string | null;
    cardId: string | null;
    /** What the bank says is left on that card, and when (SAB-212). */
    bankLeftMinor: number | null;
    bankLeftAt: string | null;
  };
  /** False when it can't be added as it is (not in the spending currency): Change fills it in. */
  canAdd: boolean;
}

/** An open ask as `GET /api/bank-asks` gives it. */
export interface OpenAsk extends BankAsk {
  /**
   * A spend of that day looks the same (`sameSpend`; the bank wrote twice about one payment). Add on the phone
   * notification asks this before it saves (SAB-193); Today finds and names the entry itself.
   */
  looksRecorded: boolean;
}

/** The notification for a message to add: Add and Skip on it, a tap opens it to change. */
export function askMessage(ask: BankAsk): PushMessage {
  const money = formatMoney(ask.amountMinor, ask.currency);
  return {
    title: `${money} · ${ask.title}?`,
    body: ask.canAdd
      ? `Bank message${ask.at ? ` ${ask.at}` : ""}. Add it as it is, skip it, or tap to change.`
      : `Bank message${ask.at ? ` ${ask.at}` : ""}. Tap to fill it in, or skip it.`,
    url: `/?ask=${ask.eventId}`,
    tag: `ask-${ask.eventId}`,
    ask,
  };
}

const SETTINGS = `select spending_currency as spendingCurrency, home_time_zone as homeTimeZone
  from settings where user_id = ?1 limit 1`;
const IN_USE = (table: "place" | "card") =>
  `select id, name, currency from ${table} where user_id = ?1 and archived = 0`;
/** The place or card he used for the last answered message from this sender. */
const LAST_ANSWER = `select s.place_id as placeId, s.card_id as cardId from day_event e
    join spend s on s.user_id = ?1 and s.id = e.spend_id
  where e.user_id = ?1 and e.sender = ?2 order by e.created_at desc limit 1`;
const HAD = "select id from day_event where user_id = ?1 and ref = ?2";
const EVENTS_OF = `select id, kind, day, at, title, amount_minor as amountMinor, currency, mark,
    spend_id as spendId from day_event where user_id = ?1 and day = ?2 order by created_at, id`;
const ENTRIES_OF = `select id, 'spend' as what, spent_on as day, spent_at as at, amount_minor as amountMinor,
    currency, note, place_id as placeId, card_id as cardId from spend where user_id = ?1 and spent_on = ?2
  union all select id, 'lent', made_on, null, amount_minor, currency, person_name, null, null from person_debt
    where user_id = ?1 and direction = 'lent' and made_on = ?2`;

/** A row of ENTRIES_OF: what the Day check needs, and how it was paid. */
type Entry = DayEntry & { placeId: string | null; cardId: string | null };

interface Names {
  id: string;
  name: string;
  currency: string;
}

/** A bank message to take in: the forwarder's (with its sender and stamp) or one shared in the app. */
interface Incoming {
  text: string;
  from: string;
  at: number;
  /** Shared in the app: `at` is when he shared it, not when it came. */
  shared?: boolean;
}

type Taken =
  | { saved: false; why: "not_set_up" | "not_a_spend" }
  | { saved: false; why: "already"; eventId: string }
  | { saved: true; ask: BankAsk | null };

/**
 * One bank message into a Day check event (SAB-119; shared ones SAB-118): read by the rules, kept
 * without its text, and an ask made unless the Day check already finds it recorded. Seen before
 * (same ref, however it came): nothing changes.
 */
async function takeMessage(d1: D1Database, userId: string, sms: Incoming): Promise<Taken> {
  const ref = await messageRef(sms.text);
  const sender = sms.from.slice(0, 40);
  const [settingsR, placesR, cardsR, hadR, lastR] = await d1.batch([
    d1.prepare(SETTINGS).bind(userId),
    d1.prepare(IN_USE("place")).bind(userId),
    d1.prepare(IN_USE("card")).bind(userId),
    d1.prepare(HAD).bind(userId, ref),
    d1.prepare(LAST_ANSWER).bind(userId, sender),
  ]);
  const settings = settingsR?.results[0] as { spendingCurrency: string; homeTimeZone: string } | undefined;
  if (!settings) return { saved: false, why: "not_set_up" };
  const had = hadR?.results[0] as { id: string } | undefined;
  if (had) return { saved: false, why: "already", eventId: had.id };
  const places = (placesR?.results ?? []) as unknown as Names[];
  const cards = (cardsR?.results ?? []) as unknown as Names[];
  const when = Number.isFinite(sms.at) && sms.at > 0 ? sms.at : Date.now();
  const day = todayIn(settings.homeTimeZone, when);
  const time = timeIn(settings.homeTimeZone, when);
  const read = readBankMessage(
    sms.text,
    sender,
    { spendingCurrency: settings.spendingCurrency, places, cards },
    // A shared message came at some earlier moment: its own words tell when, or nothing does.
    { today: day, stamp: sms.shared ? null : `${day} ${time}` },
  );
  if (!read) return { saved: false, why: "not_a_spend" };

  const reading = withLastAnswer(read, lastR?.results[0] as LastAnswer | undefined, places, cards);
  const [eventsR, entriesR] = await d1.batch([
    d1.prepare(EVENTS_OF).bind(userId, day),
    d1.prepare(ENTRIES_OF).bind(userId, day),
  ]);
  const eventId = crypto.randomUUID();
  const event: DayEvent = {
    id: eventId,
    kind: BANK_KIND,
    day,
    at: time,
    title: reading.title,
    amountMinor: reading.amountMinor,
    currency: reading.currency,
    mark: null,
  };
  // Already in Setaside (he typed it before the message came): kept for the Day check, not asked.
  const check = dayCheck(
    [...((eventsR?.results ?? []) as unknown as DayEvent[]), event],
    (entriesR?.results ?? []) as unknown as DayEntry[],
  );
  const recorded = check.rows.some((r) => r.eventId === eventId && r.state !== "missing");
  const spendId = await spendIdOf(ref, userId);
  // Kept only to go with the spend Add makes; one that is in already gets none.
  const bankLeftMinor = recorded ? null : (reading.bankLeftMinor ?? null);
  const bankLeftAt = recorded ? null : (reading.bankLeftAt ?? null);
  const now = Date.now();
  await d1
    .prepare(
      `insert into day_event (id, user_id, ref, kind, day, at, title, amount_minor, currency, sender, asks,
        spend_id, note, place_id, card_id, created_at, updated_at, bank_left_minor, bank_left_at)
      values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?17, ?18)
      on conflict (user_id, ref) do nothing`,
    )
    .bind(
      eventId,
      userId,
      ref,
      BANK_KIND,
      day,
      time,
      reading.title,
      reading.amountMinor,
      reading.currency,
      sender,
      recorded ? 0 : 1,
      spendId,
      reading.shop,
      reading.placeId,
      reading.cardId,
      now,
      bankLeftMinor,
      bankLeftAt,
    )
    .run();
  if (recorded) return { saved: true, ask: null };
  return {
    saved: true,
    ask: askOf({
      id: eventId,
      day,
      at: time,
      title: reading.title,
      amountMinor: reading.amountMinor,
      currency: reading.currency,
      spendId,
      note: reading.shop,
      placeId: reading.placeId,
      cardId: reading.cardId,
      bankLeftMinor,
      bankLeftAt,
      spendingCurrency: settings.spendingCurrency,
    }),
  };
}

/**
 * `POST /api/agent/sms` (SAB-119), behind the agent check: one forwarded SMS. Always 200 unless
 * the body is wrong, so the forwarder never retries one that is not a spend. Sent again (the
 * forwarder retries), the same message changes nothing and asks nothing.
 */
export const smsRoute = new Hono<SignedIn>().post("/sms", json(forwarded), async (c) => {
  const sms = c.req.valid("json");
  const taken = await takeMessage(c.var.db.$client, c.var.userId, {
    text: sms.text,
    from: sms.from,
    at: sms.receivedStamp ?? sms.sentStamp ?? Date.now(),
  });
  if (!taken.saved) {
    if (taken.why === "not_set_up") return c.json({ error: "not_set_up" as const }, 404);
    return c.json({ saved: false as const, why: taken.why });
  }
  if (!taken.ask) return c.json({ saved: true as const, asked: false as const }, 201);
  const pushed = await pushToDevices(c.env, c.var.db.$client, c.var.userId, askMessage(taken.ask));
  return c.json({ saved: true as const, asked: true as const, pushed }, 201);
});

/** Sender kept for a shared message: Android's Share gives only the text. */
export const SHARED_SENDER = "Shared";

/**
 * `POST /api/bank-share` (SAB-118), behind the user check: a bank SMS he shared into the app from
 * Android's Share menu (the service worker takes the share, the app posts its text here). Read like a
 * forwarded one, at the time it was shared, with no push: the app opens the ask's spend sheet itself.
 * Seen before: the ask is given back while it is still open, else null (already in).
 */
export const bankShare = new Hono<SignedIn>().post(
  "/bank-share",
  json(z.object({ text: z.string().trim().min(1).max(1600) })),
  async (c) => {
    const { userId } = c.var;
    const d1 = c.var.db.$client;
    const taken = await takeMessage(d1, userId, {
      text: c.req.valid("json").text,
      from: SHARED_SENDER,
      shared: true,
      at: Date.now(),
    });
    if (!taken.saved) {
      if (!("eventId" in taken)) {
        if (taken.why === "not_set_up") return c.json({ error: "not_set_up" as const }, 404);
        return c.json({ saved: false as const, why: taken.why });
      }
      const open = (await openAsks(d1, userId)).find((a) => a.eventId === taken.eventId) ?? null;
      return c.json({ saved: false as const, why: taken.why, ask: open });
    }
    return c.json({ saved: true as const, ask: taken.ask }, 201);
  },
);

/**
 * `POST /api/share` (SAB-118): the manifest's share target. The service worker answers it on the phone;
 * this is reached only when it couldn't (not installed yet). The text is never read here: back to the
 * app, which says to share it again.
 */
export const shareTarget = new Hono().post("/share", (c) => c.redirect("/?shared=lost", 303));

interface LastAnswer {
  placeId: string | null;
  cardId: string | null;
}

/** With no place or card named, the one he picked for this sender last time (still in use, same currency). */
function withLastAnswer(r: BankReading, last: LastAnswer | undefined, places: Names[], cards: Names[]) {
  if (r.placeId || r.cardId || !last) return r;
  const fits = (list: Names[], id: string | null) =>
    id && list.some((x) => x.id === id && x.currency === r.currency) ? id : null;
  const cardId = fits(cards, last.cardId);
  return { ...r, cardId, placeId: cardId ? null : fits(places, last.placeId) };
}

interface AskRow {
  id: string;
  day: string;
  at: string | null;
  title: string;
  amountMinor: number;
  currency: string;
  spendId: string;
  note: string | null;
  placeId: string | null;
  cardId: string | null;
  bankLeftMinor: number | null;
  bankLeftAt: string | null;
  spendingCurrency: string;
}

function askOf(r: AskRow): BankAsk {
  return {
    eventId: r.id,
    day: r.day,
    at: r.at,
    title: r.title,
    amountMinor: r.amountMinor,
    currency: r.currency,
    spend: {
      id: r.spendId,
      spentOn: r.day,
      spentAt: r.at,
      amountMinor: r.amountMinor,
      note: r.note,
      placeId: r.placeId,
      cardId: r.cardId,
      bankLeftMinor: r.bankLeftMinor,
      bankLeftAt: r.bankLeftAt,
    },
    canAdd: r.currency === r.spendingCurrency,
  };
}

/** Open messages to add: asked, not skipped or marked, and no spend from Add yet. */
const OPEN_ASKS = `select e.id, e.day, e.at, e.title, e.amount_minor as amountMinor, e.currency,
    e.spend_id as spendId, e.note, e.place_id as placeId, e.card_id as cardId,
    e.bank_left_minor as bankLeftMinor, e.bank_left_at as bankLeftAt,
    (select spending_currency from settings where user_id = ?1) as spendingCurrency
  from day_event e
  where e.user_id = ?1 and e.asks = 1 and e.mark is null
    and not exists (select 1 from spend s where s.user_id = ?1 and s.id = e.spend_id)
  order by e.day desc, e.at desc, e.created_at desc limit ${MAX_ASKS}`;

/**
 * `GET /api/bank-asks` (SAB-119), behind the user check: the messages to add on Today. One that
 * got into Setaside some other way (typed, Tell it, a chat) is left out, as the Day check sees it.
 */
export const bankAsks = new Hono<SignedIn>().get("/bank-asks", async (c) =>
  c.json({ asks: await openAsks(c.var.db.$client, c.var.userId) }),
);

/** His open asks that the Day check still finds missing, newest first, each checked against that day's spends. */
async function openAsks(d1: D1Database, userId: string): Promise<OpenAsk[]> {
  const { results } = await d1.prepare(OPEN_ASKS).bind(userId).all<AskRow>();
  if (results.length === 0) return [];
  const days = [...new Set(results.map((r) => r.day))];
  const read = await d1.batch(
    days.flatMap((day) => [
      d1.prepare(EVENTS_OF).bind(userId, day),
      d1.prepare(ENTRIES_OF).bind(userId, day),
    ]),
  );
  const missing = new Set<string>();
  const spendsOn = new Map<string, InSpend[]>();
  days.forEach((day, i) => {
    const entries = (read[2 * i + 1]?.results ?? []) as unknown as Entry[];
    spendsOn.set(
      day,
      entries.filter((e) => e.what === "spend").map((e) => ({ ...e, spentOn: e.day, spentAt: e.at })),
    );
    const check = dayCheck((read[2 * i]?.results ?? []) as unknown as DayEvent[], entries);
    for (const r of check.rows) if (r.eventId && r.state === "missing") missing.add(r.eventId);
  });
  return results
    .filter((r) => missing.has(r.id))
    .map(askOf)
    .map((a) => ({
      ...a,
      looksRecorded: sameSpend(askAsTold(a.spend, a.currency), spendsOn.get(a.day) ?? []) !== null,
    }));
}

/**
 * In front of the agent's spend save: the laptop sender (setaside-record) names its spend `spend:<ref>`.
 * When that is a message the phone already forwarded and he added, it is answered as saved, so the same
 * SMS pasted on the laptop too is one spend. Reads only his own events of that day that were added.
 */
export const laptopSameMessage = new Hono<SignedIn>().post("/spends", async (c, next) => {
  const body = await c.req.json<{ id?: unknown; spentOn?: unknown }>().catch(() => null);
  if (typeof body?.id !== "string" || typeof body.spentOn !== "string") return next();
  const d1 = c.var.db.$client;
  const { results } = await d1
    .prepare(
      `select e.ref, s.cycle_id as cycleId from day_event e join spend s on s.id = e.spend_id and s.user_id = e.user_id
        where e.user_id = ? and e.day = ? and e.spend_id is not null limit 20`,
    )
    .bind(c.var.userId, body.spentOn)
    .all<{ ref: string; cycleId: string }>();
  for (const r of results) {
    if ((await spendIdOf(r.ref)) === body.id) {
      return c.json({ ok: true as const, cycleId: r.cycleId, already: true as const }, 200);
    }
  }
  return next();
});
