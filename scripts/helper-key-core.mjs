// The laptop helper's key (SAB-187, ADR 0009): the checks and SQL of `npm run helper-key`, apart from the
// script so they are tested without a database.
import { createHash, randomBytes, randomUUID } from "node:crypto";

/** The same start as `HELPER_KEY_START` in `src/worker/helper-check.ts`. */
export const HELPER_KEY_START = "sa_helper_";

const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}$/;

/** A new key: the start plus 32 random bytes, base64url. */
export const newHelperKey = () => HELPER_KEY_START + randomBytes(32).toString("base64url");

export function checkHelperKey({ email, out, remove }) {
  const problems = [];
  if (!EMAIL.test(String(email ?? ""))) problems.push("--email takes the account's email address.");
  if (!remove && !out) problems.push("--out takes the file the key is written to.");
  if (remove && out) problems.push("--remove takes no --out.");
  return problems;
}

const owner = (email) => `(select id from user where email = '${email.toLowerCase()}')`;

/** Gives the account this key; one it had stops working. Only the hash goes in. */
export function giveSql(email, key, now = Date.now()) {
  const hash = createHash("sha256").update(key).digest("hex");
  return (
    "insert into helper_key (id, user_id, key_hash, created_at, updated_at) " +
    `select '${randomUUID()}', id, '${hash}', ${now}, ${now} from user where email = '${email.toLowerCase()}' ` +
    "on conflict (user_id) do update set key_hash = excluded.key_hash, last_seen_at = null, waits_until = null, " +
    "updated_at = excluded.updated_at returning id"
  );
}

/** Turns the helper off for the account: its key and every ask go. */
export const removeSql = (email) => [
  `delete from helper_ask where user_id = ${owner(email)}`,
  `delete from helper_key where user_id = ${owner(email)} returning id`,
];
