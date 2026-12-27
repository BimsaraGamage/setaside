import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createMiddleware } from "hono/factory";
import * as schema from "./db/schema";
import type { SignedIn } from "./user-check";

/** Every agent key starts with this, so a leaked one is easy to spot (ADR 0005). */
export const KEY_START = "sa_agent_";

/** SHA-256 of the key, hex: what is stored and looked up (never the key). */
export async function hashKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A new key: the start plus 32 random bytes, base64url (43 characters). */
export function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${KEY_START}${b64}`;
}

/** The key in `Authorization: Bearer <start>…`, or null when it is of another kind. */
export function bearerKey(header: string | undefined, start: string): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  const key = m?.[1];
  return key?.startsWith(start) ? key : null;
}

/**
 * The agent check (ADR 0005), for the agent part of the API only (`/api/agent/*`).
 * It takes an agent key and never a session, and the user check takes a session and
 * never a key, so a key opens the agent routes and nothing else. Like the user check,
 * the route gets `userId` and `mine()` for the key's own user, so every read and
 * write stays scoped to them. One D1 call: it finds the key and marks it used.
 */
export const agentCheck = createMiddleware<SignedIn>(async (c, next) => {
  const key = bearerKey(c.req.header("authorization"), KEY_START);
  if (!key) return c.json({ error: "no_key" }, 401);
  const found = await c.env.DB.prepare(
    "update agent_key set last_used_at = ?2 where key_hash = ?1 returning user_id as userId",
  )
    .bind(await hashKey(key), Date.now())
    .first<{ userId: string }>();
  if (!found) return c.json({ error: "no_key" }, 401);
  const id = found.userId;
  c.set("userId", id);
  // An agent has no name or email of its own; no agent route reads them.
  c.set("user", { id, name: "", email: "" });
  c.set("db", drizzle(c.env.DB, { schema }));
  c.set("mine", (table) => eq(table.userId, id));
  await next();
});
