// The laptop helper's service (SAB-188, ADR 0009): looks for an ask every 8 seconds, has Claude read it, checks
// the reading (`helper-read-core.mjs`) and sends the answer. It never saves anything: the user does, in the app.
//
// Nothing of an ask is ever logged: only its kind of answer, why one was refused (one word) and how long it took.
// A usage limit is a wait, not a failed try: the ask goes back and the app is told until when. So is a Claude
// login that ran out. Everything that reaches outside goes through `deps`, so the tests run it without Claude,
// the network or the clock.
import { checkReading, promptFor, READING_SCHEMA, SYSTEM_PROMPT } from "./helper-read-core.mjs";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
export const LOOK_EVERY_MS = 8 * SECOND;
/** Two of these and the sending stay inside the server's 5-minute hold. */
export const READ_TIMEOUT_MS = 110 * SECOND;
const HOLD_MS = 5 * MINUTE;
/** While it waits for usage, it says so this often. */
export const WAIT_LOOK_MS = MINUTE;
/** A limit whose end is not known: tried again after this. */
export const LIMIT_WAIT_MS = 30 * MINUTE;
export const LOGIN_WAIT_MS = 10 * MINUTE;
const OFFLINE_MAX_MS = MINUTE;
export const KEY_WAIT_MS = 5 * MINUTE;
const NOTICE_EVERY_MS = 24 * 60 * MINUTE;

/** Claude with no tools, no settings, no servers, no saved chat, and one fixed shape to answer in. */
export function claudeArgs(model) {
  return [
    "-p",
    ...model,
    "--output-format",
    "json",
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--disable-slash-commands",
    "--system-prompt",
    SYSTEM_PROMPT,
    "--json-schema",
    JSON.stringify(READING_SCHEMA),
  ];
}

/** Thrown by `post` when there is no key file: nothing is wrong, the owner has not made one. */
export class NoKey extends Error {}

/** Only what Claude needs of the environment: no API key, so it can only use the plan, never a paid call. */
export function claudeEnv(env) {
  const keep = ["HOME", "PATH", "USER", "LOGNAME", "LANG", "TMPDIR", "XDG_RUNTIME_DIR"];
  return Object.fromEntries(keep.filter((k) => env[k]).map((k) => [k, env[k]]));
}

/**
 * deps: post(path, body) → { status, body } (throws when offline); read(prompt) → { why, reading } with why "",
 * "limit", "login" or "error"; quota() → { ok, until }; sleep(ms); now(); log(line); notify(title, body).
 */
export function makeHelper(deps) {
  const { post, read, quota, sleep, now, log, notify } = deps;
  let noKey = false;
  let waitsUntil = null;
  let offline = 0;
  const told = new Map();

  function tell(what, body) {
    if (now() - (told.get(what) ?? Number.NEGATIVE_INFINITY) < NOTICE_EVERY_MS) return;
    told.set(what, now());
    notify("Setaside helper", body);
  }

  /** Until when, for a limit just hit: the end of the full window when it is known and ahead. */
  const until = (known) => (known && known > now() ? known : now() + LIMIT_WAIT_MS);

  async function send(ask, answer) {
    const heldUntil = now() + HOLD_MS;
    for (let wait = 2 * SECOND; now() < heldUntil; wait = Math.min(wait * 2, 30 * SECOND)) {
      let r = null;
      try {
        r = await post(`/asks/${ask.id}/answer`, { claim: ask.claim, round: ask.round, answer });
      } catch {
        // Offline: the same answer again, the server takes it once.
      }
      if (r && r.status < 500 && r.status !== 429) return r.status;
      await sleep(wait);
    }
    return 0;
  }

  async function giveBack(ask, time) {
    waitsUntil = time;
    try {
      await post("/seen", { waitsUntil: time, claim: ask.claim });
    } catch {
      // Offline: the hold runs out by itself.
    }
  }

  async function answer(ask) {
    const started = now();
    let got = { why: "error", reading: null };
    let result = { answer: { kind: "form" }, why: "" };
    for (let i = 0; i < 2; i++) {
      got = await read(promptFor(ask));
      if (got.why === "stopped") {
        // Given back uncounted, so it is read as soon as the service is up again.
        await giveBack(ask, null);
        log("stopped while reading: ask given back");
        return;
      }
      if (got.why === "limit" || got.why === "login") {
        const login = got.why === "login";
        await giveBack(ask, login ? now() + LOGIN_WAIT_MS : until(quota().until));
        log(login ? "waiting: the Claude login has run out" : "waiting: usage limit");
        if (login) tell("login", "It can't read: the Claude login on the laptop has run out.");
        return;
      }
      if (got.why === "") {
        result = checkReading(got.reading, ask);
        // Refused by the checks: once more, a second reading often gets it right.
        if (!result.why) break;
      }
    }
    if (got.why) result = { answer: { kind: "form" }, why: got.why };
    let status = await send(ask, result.answer);
    if (status === 400 && result.answer.kind !== "form") {
      result = { answer: { kind: "form" }, why: "server" };
      status = await send(ask, result.answer);
    }
    const cards = result.answer.entries ? ` ${result.answer.entries.length}` : "";
    log(
      `round ${ask.round}: ${result.answer.kind}${cards}${result.why ? ` (${result.why})` : ""}, ` +
        `${((now() - started) / SECOND).toFixed(1)}s, sent ${status || "no"}`,
    );
  }

  /** One look; returns how long to wait before the next. */
  async function step() {
    try {
      const left = quota();
      if (!left.ok) waitsUntil = Math.max(waitsUntil ?? 0, until(left.until));
      else if (waitsUntil !== null && waitsUntil <= now()) waitsUntil = null;
      if (waitsUntil !== null) {
        const r = await post("/seen", { waitsUntil });
        if (r.status === 401 || r.status === 404) return badKey();
        offline = 0;
        // The window may start again earlier than thought (another login): asked afresh each time.
        if (left.ok === false) waitsUntil = null;
        return WAIT_LOOK_MS;
      }
      const r = await post("/take", {});
      if (r.status === 401 || r.status === 404) return badKey();
      if (r.status !== 200) throw new Error(`status ${r.status}`);
      if (offline) log("back online");
      noKey = false;
      offline = 0;
      if (!r.body?.ask) return LOOK_EVERY_MS;
      await answer(r.body.ask);
      return 0;
    } catch (err) {
      if (err instanceof NoKey) {
        if (!noKey) log("waiting: no helper key yet");
        noKey = true;
        return OFFLINE_MAX_MS;
      }
      // Said once, not every look.
      if (!offline) log(`offline: ${err instanceof Error ? err.name : "error"}`);
      offline += 1;
      return Math.min(LOOK_EVERY_MS * 2 ** Math.min(offline - 1, 4), OFFLINE_MAX_MS);
    }
  }

  function badKey() {
    log("the app does not know this helper key");
    tell("key", "The app does not know the helper's key: make a new one with npm run helper-key.");
    return KEY_WAIT_MS;
  }

  return { step };
}
