// The laptop helper (SAB-188, ADR 0009): reads what Tell it can't, with the Claude on this laptop.
//
//   npm run helper                       runs until stopped (a systemd user service on the maintainer's laptop)
//   npm run helper:try [-- <words>]      sends the made-up messages of test/scripts/helper-cases.mjs to the real
//                                        Claude and says which came out as expected; <words> picks some by name
//
// SETASIDE_URL           the app's address (none: APP_URL in wrangler.jsonc)
// SETASIDE_HELPER_KEY    the file with the key `npm run helper-key` wrote (none: ~/.config/setaside/helper-key)
// SETASIDE_NOTIFY_CMD    the owner's own way to be told, run with title and body as $1 $2
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { classify, normalModel, quotaGate } from "./feedback-auto-core.mjs";
import { claudeArgs, claudeEnv, makeHelper, NoKey, READ_TIMEOUT_MS } from "./helper-core.mjs";

const HOUR = 3_600_000;
const here = fileURLToPath(new URL(".", import.meta.url));
const log = (line) => console.log(line);

/** An empty folder for Claude to stand in, gone when this stops. */
mkdirSync(tmpdir(), { recursive: true });
const empty = mkdtempSync(join(tmpdir(), "setaside-helper-"));
process.on("exit", () => rmSync(empty, { recursive: true, force: true }));

let running = null;
const stop = new AbortController();
let model = null;
let modelAt = 0;

/** One reading by Claude: { why, reading }. */
function read(prompt) {
  // Asked again each hour, so a new Opus is followed.
  if (!model || Date.now() - modelAt > HOUR) {
    model = normalModel();
    modelAt = Date.now();
  }
  return new Promise((done) => {
    const child = spawn("claude", claudeArgs(model), {
      cwd: empty,
      env: claudeEnv(process.env),
      timeout: READ_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    running = child;
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.stdin.on("error", () => {});
    child.on("error", () => done({ why: "error", reading: null }));
    child.on("close", (code) => {
      running = null;
      if (stop.signal.aborted) return done({ why: "stopped", reading: null });
      let said = null;
      try {
        said = JSON.parse(out);
      } catch {
        // Cut off or not JSON: classified by its exit and stderr.
      }
      // Only a run that failed is searched for a limit or login: his own words could name one.
      const [why] = code === 0 && said && !said.is_error ? [""] : classify(code || 1, said, err);
      done({ why, reading: said?.structured_output ?? null, usage: said?.usage });
    });
    child.stdin.end(prompt);
  });
}

function quota() {
  let claudeJson = "";
  try {
    claudeJson = readFileSync(join(homedir(), ".claude.json"), "utf8");
  } catch {
    return { ok: true, until: null };
  }
  const [ok, , until] = quotaGate({
    claudeJson,
    cacheDir: join(homedir(), ".local/share/cqm/cache"),
    now: Date.now(),
    sha256: (s) => createHash("sha256").update(s).digest("hex"),
  });
  return { ok, until: until ?? null };
}

async function serve() {
  const base =
    process.env.SETASIDE_URL ||
    /"APP_URL":\s*"([^"]+)"/.exec(readFileSync(join(here, "../wrangler.jsonc"), "utf8"))?.[1];
  const url = new URL("/api/helper", base);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    console.error("SETASIDE_URL must be https.");
    process.exit(1);
  }
  const keyFile = process.env.SETASIDE_HELPER_KEY || join(homedir(), ".config/setaside/helper-key");
  for (const sig of ["SIGTERM", "SIGINT"])
    process.on(sig, () => {
      running?.kill("SIGKILL");
      stop.abort();
    });
  const helper = makeHelper({
    read,
    quota,
    log,
    now: Date.now,
    sleep: (ms) => delay(ms, undefined, { signal: stop.signal }),
    post: async (path, body) => {
      let key = "";
      try {
        // Read each time: a new key works without a restart.
        key = readFileSync(keyFile, "utf8").trim();
      } catch {
        throw new NoKey();
      }
      // Giving an ask back is let through while stopping.
      const signals = body.claim && path === "/seen" ? [] : [stop.signal];
      const res = await fetch(url + path, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.any([...signals, AbortSignal.timeout(20_000)]),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    notify: (title, body) => {
      const cmd = process.env.SETASIDE_NOTIFY_CMD;
      if (cmd) spawnSync("sh", ["-c", cmd, "sh", title, body], { timeout: 30_000 });
    },
  });
  // Its own files changed (a new version pulled): stop, and systemd starts the new one.
  const files = ["helper.mjs", "helper-core.mjs", "helper-read-core.mjs", "feedback-auto-core.mjs"];
  const stamp = () => {
    try {
      return files.map((f) => statSync(join(here, f)).mtimeMs).join();
    } catch {
      return null; // in the middle of a pull
    }
  };
  const started = stamp();
  log("started");
  while (!stop.signal.aborted) {
    const wait = await helper.step();
    if (stop.signal.aborted) break;
    const at = stamp();
    if (at && at !== started) {
      log("new version: starting again");
      break;
    }
    await delay(wait, undefined, { signal: stop.signal }).catch(() => {});
  }
  log("stopped");
}

async function tryCases(words) {
  const { tryAll } = await import("./helper-try.mjs");
  process.exitCode = (await tryAll({ read, words, log })) ? 0 : 1;
}

const [mode, ...rest] = process.argv.slice(2);
await (mode === "try" ? tryCases(rest) : serve());
