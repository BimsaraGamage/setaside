// A safe copy of the live database (ticket SAB-155, docs/self-hosting.md "A safe copy"): exports all of it, checks it is
// whole and can go back in, locks it with age, and keeps 14 daily and 12 monthly copies on this computer.
//
//   npm run safe-copy                 one copy of the live database (the app waits for the seconds it takes)
//   npm run safe-copy -- --local      the local database (npm run dev) instead, to try it
//
//   SETASIDE_COPY_RECIPIENT           the age public key ("age1…") the copies are locked with; needed
//   SETASIDE_COPY_DIR                 where the copies go; default ~/.local/state/setaside-copy
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID   as for any wrangler command (the token needs D1: Edit)
//
// The open export is only ever in a private folder in memory and is deleted however the run ends. In the copies' folder,
// `last-success` is touched by a good run and `last-error` says why the last one failed: watch both from outside, since a
// job that never starts can't say so itself.
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { constants, zstdCompressSync } from "node:zlib";
import {
  checkCopy,
  copyName,
  counts,
  differences,
  mayGo,
  open,
  putBackSql,
  withoutLinks,
} from "./safe-copy-core.mjs";

const { values } = parseArgs({
  options: { local: { type: "boolean", default: false }, config: { type: "string" } },
});
const repo = resolve(import.meta.dirname, "..");
const config = values.config ? resolve(values.config) : join(repo, "wrangler.jsonc");
const dir = process.env.SETASIDE_COPY_DIR || join(homedir(), ".local/state/setaside-copy");
/** Waits before each new try of a failed export (a dropped line). */
const WAITS = (process.env.SETASIDE_COPY_WAITS ?? "90,300").split(",").map((s) => Number(s) * 1000);
const EXPORT_LIMIT = 10 * 60_000;

process.umask(0o077);
const started = Date.now();
let scratch;
let child;

const cleanUp = () => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
};
process.on("exit", cleanUp);
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
]) {
  process.on(signal, () => {
    fail(new Error(`stopped (${signal})`));
    if (!child) process.exit(code);
    // The folder is deleted on exit, so nothing may still be writing in it.
    child.on("close", () => process.exit(code));
    setTimeout(() => process.exit(code), 5000);
    killAll();
  });
}

/** Stops the command and whatever it started: wrangler runs its real work in a second process. */
function killAll() {
  try {
    if (child?.pid) process.kill(-child.pid, "SIGKILL");
  } catch {
    // already gone
  }
}

function fail(error) {
  const words = withoutLinks(String(error?.message ?? error)).trim();
  console.error(`safe copy failed: ${words}`);
  try {
    writeFileSync(join(dir, "last-error"), `${words}\n`);
  } catch {
    // no folder to write in: the exit code still says it
  }
}

/** Runs a command in a process group of its own; its output only comes back in the error, without links. Resolves with stdout. */
function run(what, cmd, args, { input, env, timeout } = {}) {
  return new Promise((done, bad) => {
    child = spawn(cmd, args, {
      cwd: repo,
      env: env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    const out = [];
    let words = "";
    const timer = timeout && setTimeout(killAll, timeout);
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => {
      words = (words + d).slice(-4000);
    });
    child.stdin.on("error", () => {}); // it ended early: the exit code says why
    child.stdin.end(input);
    child.on("error", (e) => {
      clearTimeout(timer);
      child = undefined;
      bad(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      child = undefined;
      if (code === 0) return done(Buffer.concat(out));
      bad(new Error(`${what}: ${words.trim() || (signal ?? `exit ${code}`)}`));
    });
  });
}

async function exportDatabase(to) {
  const args = [join(repo, "node_modules/wrangler/bin/wrangler.js"), "d1", "export", "DB"];
  args.push(values.local ? "--local" : "--remote", "--skip-confirmation", "--config", config, "--output", to);
  // wrangler's own log holds the link to the export, so it goes in the folder that is deleted.
  const env = {
    ...process.env,
    WRANGLER_LOG_PATH: join(scratch, "logs"),
    WRANGLER_SEND_METRICS: "false",
    NO_COLOR: "1",
  };
  for (let tries = 0; ; tries++) {
    try {
      await run("export", process.execPath, args, { env, timeout: EXPORT_LIMIT });
      if (!statSync(to, { throwIfNoEntry: false })?.size) throw new Error("export: nothing came");
      return;
    } catch (e) {
      rmSync(to, { force: true });
      if (tries >= WAITS.length) throw e;
      console.log(`export failed, trying again in ${WAITS[tries] / 1000} s`);
      await wait(WAITS[tries]);
    }
  }
}

async function main() {
  const recipient = process.env.SETASIDE_COPY_RECIPIENT ?? "";
  if (!/^age1[0-9a-z]+$/.test(recipient)) throw new Error("SETASIDE_COPY_RECIPIENT is not an age public key");
  // systemd's RuntimeDirectory= is emptied even when the run is killed; else the login's own folder in memory.
  const memory = process.env.RUNTIME_DIRECTORY || process.env.XDG_RUNTIME_DIR;
  if (!memory) throw new Error("no private folder in memory (XDG_RUNTIME_DIR)");
  scratch = mkdtempSync(join(memory, "setaside-copy-"));

  const plain = join(scratch, "export.sql");
  await exportDatabase(plain);
  const exportedIn = Date.now() - started;
  const sql = readFileSync(plain);
  rmSync(plain);

  const db = open(sql.toString("utf8"));
  const migrations = new Map(
    readdirSync(join(repo, "migrations"))
      .filter((n) => n.endsWith(".sql"))
      .map((n) => [n, readFileSync(join(repo, "migrations", n), "utf8")]),
  );
  const problems = checkCopy(db, migrations);
  if (problems.length) throw new Error(`the export is not whole: ${problems.slice(0, 5).join(", ")}`);
  // A copy that can't go back in is no copy: try it now, not on the day it is needed.
  const back = open(putBackSql(db));
  const differ = differences(db, back);
  if (differ.length) throw new Error(`the export does not go back in: ${differ.slice(0, 5).join(", ")}`);
  const { tables, rows } = counts(db);

  const zipped = zstdCompressSync(sql, { params: { [constants.ZSTD_c_compressionLevel]: 19 } });
  const locked = await run("age", "age", ["-r", recipient], { input: zipped, timeout: 60_000 });
  if (!locked.subarray(0, 21).equals(Buffer.from("age-encryption.org/v1")))
    throw new Error("age: not locked");

  const name = copyName(new Date(started));
  const part = join(dir, `.${name}.part`);
  writeFileSync(part, locked, { flush: true });
  renameSync(part, join(dir, name));

  // Only now, with a good new copy in place, may old ones go.
  const old = mayGo(readdirSync(dir));
  for (const n of old) rmSync(join(dir, n));
  writeFileSync(join(dir, "last-success"), `${new Date().toISOString()}\n`);
  rmSync(join(dir, "last-error"), { force: true });
  console.log(
    `${name}: ${tables} tables, ${rows} rows, ${sql.length} bytes, ${locked.length} locked, ` +
      `export ${(exportedIn / 1000).toFixed(1)} s, ${old.length} old removed`,
  );
}

mkdirSync(dir, { recursive: true });
chmodSync(dir, 0o700);
try {
  await main();
} catch (e) {
  fail(e);
  process.exitCode = 1;
}
