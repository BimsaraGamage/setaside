import { createMiddleware } from "hono/factory";
import { bearerKey, hashKey } from "./agent-check";
import { getAuth } from "./auth";
import type { SignedIn } from "./user-check";

/** Every helper key starts with this: never an agent key, never a session (ADR 0009). */
export const HELPER_KEY_START = "sa_helper_";

/** What the helper's routes get: only whose asks it may take. No `mine()`, so no other table is in reach. */
export interface Helper {
  Bindings: Env;
  Variables: { helperUserId: string };
}

/**
 * The helper check (ADR 0009), for `/api/helper/*` only. Without a good helper key the answer is the one
 * an address that does not exist gives (401 signed out, 404 signed in), so the part can't be told from nothing.
 */
export const helperCheck = createMiddleware<Helper>(async (c, next) => {
  const key = bearerKey(c.req.header("authorization"), HELPER_KEY_START);
  const found = key
    ? await c.env.DB.prepare("select user_id as userId from helper_key where key_hash = ?1")
        .bind(await hashKey(key))
        .first<{ userId: string }>()
    : null;
  if (!found) {
    const session = await getAuth(c.env, c.req.raw).api.getSession({ headers: c.req.raw.headers });
    return session ? c.notFound() : c.json({ error: "signed_out" }, 401);
  }
  c.set("helperUserId", found.userId);
  await next();
});

/** The phone's side: an account with no helper key gets 404, as if the routes were not there. */
export const hasHelper = createMiddleware<SignedIn>(async (c, next) => {
  const { db, userId } = c.var;
  const key = await db.$client.prepare("select 1 from helper_key where user_id = ?1").bind(userId).first();
  if (!key) return c.notFound();
  await next();
});
