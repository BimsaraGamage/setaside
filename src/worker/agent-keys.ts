import { and, asc, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";
import { hashKey, KEY_START, newKey } from "./agent-check";
import { laptopSameMessage, smsRoute } from "./bank-messages";
import { addEvents } from "./day-check";
import { agentKey } from "./db/schema";
import { json } from "./json";
import { addPersonDebt } from "./people";
import { addSpend } from "./spends";
import type { SignedIn } from "./user-check";
import { readForWrite } from "./write-read";

/** At most this many keys per account (ADR 0005). */
export const MAX_AGENT_KEYS = 5;

const newAgentKey = z.object({ name: z.string().trim().min(1).max(40) });

/**
 * Settings → Agent keys (ADR 0005, spec 13), behind the user check: a signed-in
 * user lists, makes and removes their own keys. The key is in the answer that
 * makes it, once; after that only its start (`prefix`) is shown.
 */
export const agentKeys = new Hono<SignedIn>()
  .get("/agent-keys", async (c) => {
    const { db, mine } = c.var;
    const keys = await db
      .select({
        id: agentKey.id,
        name: agentKey.name,
        prefix: agentKey.prefix,
        createdAt: agentKey.createdAt,
        lastUsedAt: agentKey.lastUsedAt,
      })
      .from(agentKey)
      .where(mine(agentKey))
      .orderBy(asc(agentKey.createdAt), asc(agentKey.id));
    return c.json({ keys });
  })
  .post("/agent-keys", json(newAgentKey), async (c) => {
    const { db, mine, userId } = c.var;
    const { name } = c.req.valid("json");
    const had = await db.select({ n: count() }).from(agentKey).where(mine(agentKey)).get();
    if ((had?.n ?? 0) >= MAX_AGENT_KEYS) return c.json({ error: "too_many" as const }, 409);
    const key = newKey();
    const id = crypto.randomUUID();
    const prefix = key.slice(0, KEY_START.length + 4);
    await db.insert(agentKey).values({ id, userId, name, prefix, keyHash: await hashKey(key) });
    return c.json({ id, name, prefix, key }, 201);
  })
  .delete("/agent-keys/:id", async (c) => {
    const { db, mine } = c.var;
    const gone = await db
      .delete(agentKey)
      .where(and(mine(agentKey), eq(agentKey.id, c.req.param("id"))))
      .returning({ id: agentKey.id });
    if (!gone.length) return c.json({ error: "not_found" as const }, 404);
    return c.json({ ok: true as const });
  });

interface Choice {
  id: string;
  name: string;
  currency: string;
}

const IN_USE = (table: "place" | "pot" | "card", order: string) =>
  `select id, name, currency from ${table} where user_id = ?1 and archived = 0 order by ${order}`;

/**
 * Money lent only (ADR 0005): an agent never records money borrowed, which brings
 * in income and a payback commitment. The body is read once and kept for the route.
 */
export const lentOnly = createMiddleware<SignedIn>(async (c, next) => {
  const body = (await c.req.json().catch(() => null)) as { direction?: unknown } | null;
  if (body?.direction !== "lent") return c.json({ error: "lent_only" as const }, 400);
  await next();
});

/**
 * The agent part of the API (ADR 0005), behind the agent check: what an agent
 * needs to pick where a spend came from, saving the spend itself, and money lent
 * to a person (I lent money), each through the same route and checks as the app
 * (`addSpend`, `addPersonDebt`), and the events of a day for the Day check (`addEvents`, ADR 0006), and
 * a bank SMS the phone forwards (`smsRoute`, SAB-119).
 */
export const agentRoutes = new Hono<SignedIn>()
  .get("/choices", async (c) => {
    // One D1 batch, like a write's read (SAB-45).
    const { now, places, pots, cards } = await readForWrite<{
      places: Choice[];
      pots: Choice[];
      cards: Choice[];
    }>(c, {
      places: [IN_USE("place", "sort_order, created_at, id")],
      pots: [IN_USE("pot", "created_at, id")],
      cards: [IN_USE("card", "created_at, id")],
    });
    if (!now) return c.json({ error: "not_set_up" as const }, 404);
    return c.json({ today: now.today, spendingCurrency: now.settings.spendingCurrency, places, pots, cards });
  })
  .route("/", laptopSameMessage)
  .route("/", addSpend)
  .use("/people", lentOnly)
  .route("/", addPersonDebt)
  .route("/", addEvents)
  .route("/", smsRoute);
