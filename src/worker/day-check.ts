import { and, eq, gte, lte, sql } from "drizzle-orm";
import { Hono } from "hono";
import * as z from "zod";
import { addDays, type DayEntry, type DayEvent, dayCheck, daySummaries, isDay } from "../money";
import { dayEvent, personDebt, spend } from "./db/schema";
import { json } from "./json";
import type { SignedIn } from "./user-check";

/** Days counted in the strip of recent days on the Day check. */
export const DAY_STRIP = 7;
/** At most this many events in one send. */
export const MAX_EVENTS = 100;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const day = z.string().refine(isDay);

const sentEvent = z
  .object({
    ref: z.string().trim().min(1).max(120),
    kind: z.string().trim().min(1).max(30),
    day,
    at: time.nullish(),
    title: z.string().trim().min(1).max(160),
    amountMinor: z.number().int().positive().nullish(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullish(),
    status: z.enum(["recorded", "missing"]).nullish(),
    recordedIn: z.string().trim().max(80).nullish(),
  })
  // Either the sender says whether it got recorded, or Setaside matches it by amount.
  .refine((e) => e.status != null || (e.amountMinor != null && e.currency != null));

const sentEvents = z.object({ events: z.array(sentEvent).min(1).max(MAX_EVENTS) });

/**
 * `POST /api/agent/events` (ADR 0006), behind the agent check: an agent sends the events of a
 * day it knows about. Sending one again (same `ref`) changes the same row and keeps his mark.
 */
export const addEvents = new Hono<SignedIn>().post("/events", json(sentEvents), async (c) => {
  const { db, userId } = c.var;
  const { events } = c.req.valid("json");
  const writes = events.map((e) => {
    const values = {
      kind: e.kind,
      day: e.day,
      at: e.at ?? null,
      title: e.title,
      amountMinor: e.amountMinor ?? null,
      currency: e.currency ?? null,
      status: e.status ?? null,
      recordedIn: e.recordedIn || null,
    };
    return db
      .insert(dayEvent)
      .values({ id: crypto.randomUUID(), userId, ref: e.ref, ...values })
      .onConflictDoUpdate({
        target: [dayEvent.userId, dayEvent.ref],
        set: { ...values, updatedAt: new Date() },
      });
  });
  const [first, ...rest] = writes;
  if (first) await db.batch([first, ...rest]);
  return c.json({ saved: events.length }, 201);
});

const markBody = z.object({ mark: z.enum(["recorded", "not_needed"]).nullable() });

/**
 * The Day check (spec 10 › Past), behind the user check: one day's events with whether each got
 * recorded, the recent days' counts, and his own mark on an event.
 */
export const dayCheckRoutes = new Hono<SignedIn>()
  .get("/day-check", async (c) => {
    const { db, mine } = c.var;
    const to = c.req.query("day") ?? "";
    if (!isDay(to)) return c.json({ error: "bad_request" as const }, 400);
    const from = addDays(to, -(DAY_STRIP - 1));
    const [events, spends, lent] = await db.batch([
      db
        .select({
          id: dayEvent.id,
          kind: dayEvent.kind,
          day: dayEvent.day,
          at: dayEvent.at,
          title: dayEvent.title,
          amountMinor: dayEvent.amountMinor,
          currency: dayEvent.currency,
          status: dayEvent.status,
          recordedIn: dayEvent.recordedIn,
          mark: dayEvent.mark,
        })
        .from(dayEvent)
        .where(and(mine(dayEvent), gte(dayEvent.day, from), lte(dayEvent.day, to)))
        .orderBy(dayEvent.createdAt, dayEvent.id),
      db
        .select({
          id: spend.id,
          day: spend.spentOn,
          at: spend.spentAt,
          amountMinor: spend.amountMinor,
          currency: spend.currency,
          note: spend.note,
        })
        .from(spend)
        .where(and(mine(spend), gte(spend.spentOn, from), lte(spend.spentOn, to)))
        .orderBy(spend.createdAt, spend.id),
      db
        .select({
          id: personDebt.id,
          day: personDebt.madeOn,
          at: sql<string | null>`null`,
          amountMinor: personDebt.amountMinor,
          currency: personDebt.currency,
          note: personDebt.personName,
        })
        .from(personDebt)
        .where(
          and(
            mine(personDebt),
            eq(personDebt.direction, "lent"),
            gte(personDebt.madeOn, from),
            lte(personDebt.madeOn, to),
          ),
        )
        .orderBy(personDebt.createdAt, personDebt.id),
    ]);
    const evs = events as DayEvent[];
    const entries: DayEntry[] = [
      ...spends.map((s) => ({ ...s, what: "spend" as const })),
      ...lent.map((p) => ({ ...p, what: "lent" as const })),
    ];
    const check = dayCheck(
      evs.filter((e) => e.day === to),
      entries.filter((e) => e.day === to),
    );
    return c.json({ day: to, ...check, days: daySummaries(from, to, evs, entries) });
  })
  .post("/day-check/:id/mark", json(markBody), async (c) => {
    const { db, mine } = c.var;
    const { mark } = c.req.valid("json");
    const done = await db
      .update(dayEvent)
      .set({ mark })
      .where(and(mine(dayEvent), eq(dayEvent.id, c.req.param("id"))))
      .returning({ id: dayEvent.id });
    if (!done.length) return c.json({ error: "not_found" as const }, 404);
    return c.json({ ok: true as const });
  });
