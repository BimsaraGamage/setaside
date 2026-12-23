import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript script, no types
import * as core from "../../scripts/safe-copy-core.mjs";

// The safe copy and putting it back (ticket SAB-155). All data here is made up.

const repo = resolve(import.meta.dirname, "../..");
const migrations = new Map(
  readdirSync(join(repo, "migrations"))
    .filter((n) => n.endsWith(".sql"))
    .sort()
    .map((n) => [n, readFileSync(join(repo, "migrations", n), "utf8")]),
);

const NOTES = [
  "O'Brien; tea",
  "සිංහල තේ",
  "tab\there",
  "line\nbreak",
  "cr\r\nlf",
  "=1+1",
  "emoji 🍜",
  'quote " here',
  "back\\slash",
  "-- not a comment;",
  "",
  "nul \0 in it",
];
/** As big as a feedback picture may be. */
const picture = (letter: string) => `data:image/webp;base64,${letter.repeat(400_000)}`;

const text = (v: string) => `'${v.replaceAll("'", "''")}'`;
const name = (v: string) => `"${v}"`;

/** One made-up row in every table, parents first, plus awkward notes; as SQL statements. */
function madeUp(): string[] {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  for (const sql of migrations.values()) db.exec(sql);
  const tables = db
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite!_%' escape '!'")
    .all()
    .map((r) => String(r.name));
  const made = new Map<string, Record<string, string>>();
  const out: string[] = [];
  const fill = (table: string) => {
    if (made.has(table)) return;
    const row: Record<string, string> = {};
    made.set(table, row);
    for (const f of db.prepare(`pragma foreign_key_list(${name(table)})`).all()) {
      if (f.table === table) continue;
      fill(String(f.table));
      row[String(f.from)] = made.get(String(f.table))?.[String(f.to)] ?? "NULL";
    }
    for (const c of db.prepare(`pragma table_info(${name(table)})`).all()) {
      const column = String(c.name);
      if (row[column] || (!c.notnull && !c.pk)) continue;
      row[column] = /int|real/i.test(String(c.type)) ? "7" : text(`${table} ${column}`);
    }
    out.push(
      `INSERT INTO ${name(table)} (${Object.keys(row).map(name)}) VALUES (${Object.values(row).join(",")});`,
    );
  };
  tables.forEach(fill);
  const again = (table: string, change: Record<string, string>) => {
    const row = { ...made.get(table), ...change };
    out.push(
      `INSERT INTO ${name(table)} (${Object.keys(row).map(name)}) VALUES (${Object.values(row).join(",")});`,
    );
  };
  NOTES.forEach((note, i) => {
    again("spend", { id: text(`spend ${i}`), note: text(note).replaceAll("\0", "'||char(0)||'") });
  });
  return out;
}

/** The migrations table as wrangler keeps it, with every migration in it. */
const migrated = `CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);
${[...migrations.keys()].map((n) => `INSERT INTO d1_migrations (name) VALUES (${text(n)});`).join("\n")}`;

function whole(): DatabaseSync {
  const db = core.open("") as DatabaseSync;
  for (const sql of migrations.values()) db.exec(sql);
  db.exec(migrated);
  db.exec(madeUp().join("\n"));
  const pic = db.prepare("update feedback set screenshot = ?, picture = ?");
  pic.run(picture("A"), `${picture("'")}🍜`);
  return db;
}

describe("what counts as a whole copy", () => {
  it("knows every table the app has", () => {
    const schema = readFileSync(join(repo, "src/worker/db/schema.ts"), "utf8");
    const db = whole();
    const names = [...schema.matchAll(/sqliteTable\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(30);
    for (const n of names) {
      db.exec(`ALTER TABLE "${n}" RENAME TO "gone"`);
      expect(core.checkCopy(db, migrations)).toContain(`no table ${n}`);
      db.exec(`ALTER TABLE "gone" RENAME TO "${n}"`);
    }
    expect(core.checkCopy(db, migrations)).toEqual([]);
  });

  it("refuses one cut off, with no user, or with a row pointing nowhere", () => {
    let db = whole();
    const index = db.prepare("select name from sqlite_master where type='index' and sql is not null").get();
    db.exec(`DROP INDEX "${index?.name}"`);
    expect(core.checkCopy(db, migrations)).toEqual([`no index ${index?.name}`]);

    db = whole();
    db.exec("DELETE FROM user");
    const words = core.checkCopy(db, migrations).join();
    expect(words).toContain("no user in it");
    expect(words).toContain("rows point to a row that is not there");

    expect(core.checkCopy(core.open(""), migrations)).toEqual(["no table d1_migrations"]);
    // Its words go in a log: never a piece of somebody's text.
    for (const sql of ["INSERT INTO spend VALUES ('secret", "secret", "SELECT 1 secret secret"]) {
      expect(() => core.open(sql)).toThrow(/^the export does not load: [a-z ]+ \(SQLite \d+\)$/);
      expect(() => core.open(sql)).not.toThrow(/secret/);
    }
    expect(() => core.open("INSERT INTO spend VALUES ('secret")).toThrow(/does not load/);
  });

  it("takes one from before a migration that is merged but not released", () => {
    const later = new Map([...migrations, ["9999_later.sql", "CREATE TABLE later (id text);"]]);
    expect(core.checkCopy(whole(), later)).toEqual([]);
  });
});

describe("putting it back", () => {
  it("brings back every row, with no statement too long for D1 and parents first", () => {
    const db = whole();
    const sql: string = core.putBackSql(db);
    const back = core.open(sql);
    expect(core.differences(db, back)).toEqual([]);
    expect(back.prepare("select picture from feedback").get().picture).toBe(`${picture("'")}🍜`);
    // Foreign keys on, statement by statement, as D1 runs it.
    const strict = new DatabaseSync(":memory:");
    strict.exec(sql);
    expect(core.differences(db, strict)).toEqual([]);
    for (const line of sql.split(";\n")) expect(Buffer.byteLength(line)).toBeLessThan(100_000);
  });

  it("splits a row of many middling texts, and keeps numbers and bytes as they are", () => {
    const cols = Array.from({ length: 9 }, (_, i) => `c${i}`);
    const db = core.open(`CREATE TABLE t (id text primary key, n, r, b blob, ${cols.join(",")});
      INSERT INTO t VALUES ('a', 9007199254740993, 5.0, x'00ff', ${cols.map(() => `'${"x".repeat(15_000)}'`)});`);
    const back = core.open(core.putBackSql(db));
    expect(core.differences(db, back)).toEqual([]);
    back.exec("UPDATE t SET r = 5");
    expect(core.differences(db, back)).toEqual(["t: rows differ (1 and 1)"]);
  });

  it("takes texts with a NUL character, also one of nothing else", () => {
    const db = core.open(`CREATE TABLE "it's" (id text primary key, note text); -- it's
      INSERT INTO "it's" VALUES ('a','O''Brien\0'';tea'),('b','${"\0".repeat(200_000)}'),('c','සිං\0හල');`);
    expect(db.prepare(`select note from "it's" where id <> 'b' order by id`).all()).toEqual([
      { note: "O'Brien\0';tea" },
      { note: "සිං\0හල" },
    ]);
    const sql: string = core.putBackSql(db);
    expect(sql).not.toContain("\0");
    for (const line of sql.split(";\n")) expect(Buffer.byteLength(line)).toBeLessThan(100_000);
    expect(core.differences(db, core.open(sql))).toEqual([]);
  });

  it("says what differs without showing it", () => {
    const [a, b] = [whole(), whole()];
    b.exec("UPDATE spend SET note = 'private words' WHERE id = 'spend 1'; DROP TABLE pot_allocation");
    const found = core.differences(a, b);
    expect(found).toContain("spend: rows differ (13 and 13)");
    expect(found).toContain("table pot_allocation: not the same shape");
    expect(found.join()).not.toContain("private words");
  });
});

describe("which copies stay", () => {
  it("keeps 14 days and the first copy of 12 months, and never names another file", () => {
    // Every day for 500 days, tidied each day as the job does.
    let kept: string[] = ["last-success", "last-error", "notes.sql.zst.age", ".2026-01-01.sql.zst.age.part"];
    const others = [...kept];
    for (let i = 0; i < 500; i++) {
      kept.push(core.copyName(new Date(2026, 0, 10 + i, 3, 7)));
      const old = core.mayGo(kept);
      expect(old).not.toContain(kept.at(-1));
      kept = kept.filter((n) => !old.includes(n));
    }
    expect(kept).toEqual(expect.arrayContaining(others));
    const copies = kept.filter((n) => !others.includes(n)).sort();
    expect(copies.slice(-14)[0]).toBe("2027-05-11.sql.zst.age");
    expect(copies.at(-1)).toBe("2027-05-24.sql.zst.age");
    // June 2026 to May 2027, each the first of its month.
    const months = copies.slice(0, -14).map((n) => n.slice(0, 10));
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2026-06-01");
    expect(months.every((d) => d.endsWith("-01"))).toBe(true);
  });

  it("drops nothing while there are few", () => {
    expect(core.mayGo(["2026-12-24.sql.zst.age", "2026-12-25.sql.zst.age"])).toEqual([]);
  });
});

it("leaves web addresses out of an error", () => {
  expect(core.withoutLinks("valid for one hour: https://x.example/a?sig=1 end")).toBe(
    "valid for one hour: <link> end",
  );
});

// The two scripts as they are run, against wrangler's own local database.
describe("the whole way, out and in", { timeout: 240_000 }, () => {
  let box: string;
  let env: NodeJS.ProcessEnv;
  let recipient = "age1madeup";
  let unlock: (file: string) => Buffer;
  const at = (...parts: string[]) => join(box, ...parts);
  const wrangler = (folder: string, ...args: string[]) =>
    execFileSync(
      process.execPath,
      [
        join(repo, "node_modules/wrangler/bin/wrangler.js"),
        ...args,
        "--config",
        at(folder, "wrangler.jsonc"),
      ],
      { cwd: at(folder), env, stdio: "pipe", maxBuffer: 64 * 1024 * 1024 },
    );
  const copy = (more: NodeJS.ProcessEnv = {}, folder = "live") =>
    spawnSync(
      process.execPath,
      [join(repo, "scripts/safe-copy.mjs"), "--local", "--config", at(folder, "wrangler.jsonc")],
      { env: { ...env, ...more }, encoding: "utf8" },
    );
  const copies = () => readdirSync(at("copies")).filter((n) => n.endsWith(".age"));
  const today = () => at("copies", copies().sort().at(-1) ?? "none");

  beforeAll(() => {
    box = mkdtempSync(join(tmpdir(), "safe-copy-test-"));
    for (const d of ["bin", "memory", "live", "new"]) mkdirSync(at(d));
    for (const d of ["live", "new"]) {
      cpSync(join(repo, "migrations"), at(d, "migrations"), { recursive: true });
      writeFileSync(
        at(d, "wrangler.jsonc"),
        JSON.stringify({
          name: "made-up",
          compatibility_date: "2026-11-01",
          d1_databases: [
            { binding: "DB", database_name: "made-up", database_id: "made-up", migrations_dir: "migrations" },
          ],
        }),
      );
    }
    const real = spawnSync("age-keygen", ["-o", at("key.txt")], { encoding: "utf8" });
    if (real.status === 0) {
      recipient = /age1[0-9a-z]+/.exec(readFileSync(at("key.txt"), "utf8"))?.[0] ?? "";
      unlock = (file) => execFileSync("age", ["-d", "-i", at("key.txt"), file], { stdio: "pipe" });
    } else {
      // No age on this computer (CI): a stand-in that only marks the file.
      writeFileSync(at("bin/age"), "#!/bin/sh\necho age-encryption.org/v1\nexec cat\n");
      chmodSync(at("bin/age"), 0o755);
      unlock = (file) => {
        const all = readFileSync(file);
        return all.subarray(all.indexOf("\n") + 1);
      };
    }
    env = {
      ...process.env,
      PATH: `${at("bin")}${delimiter}${process.env.PATH}`,
      XDG_RUNTIME_DIR: at("memory"),
      RUNTIME_DIRECTORY: "",
      SETASIDE_COPY_DIR: at("copies"),
      SETASIDE_COPY_RECIPIENT: recipient,
      SETASIDE_COPY_WAITS: "0",
      WRANGLER_SEND_METRICS: "false",
      CLOUDFLARE_API_TOKEN: "",
      CI: "1",
    };
    wrangler("live", "d1", "migrations", "apply", "DB", "--local");
    // Statement by statement in one file, the pictures in pieces: the same limit as live.
    const seed = core.open("") as DatabaseSync;
    for (const sql of migrations.values()) seed.exec(sql);
    const pieces = [0, 1, 2, 3, 4].map(
      (i) => `UPDATE feedback SET screenshot = coalesce(screenshot, '') || '${String(i).repeat(80_000)}',
        picture = coalesce(picture, '') || '${"abcde"[i]?.repeat(80_000)}';`,
    );
    const two = pieces.flatMap((p) => {
      const [a, b] = p.replace(";", "").split("',\n");
      return [`${a}';`, `UPDATE feedback SET ${b?.trim()};`];
    });
    writeFileSync(at("seed.sql"), [...madeUp(), ...two].join("\n"));
    wrangler("live", "d1", "execute", "DB", "--local", "--file", at("seed.sql"));
  }, 240_000);

  afterAll(() => rmSync(box, { recursive: true, force: true }));

  it("makes a locked copy, and it goes into an empty database with no difference", () => {
    const run = copy();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(copies()).toHaveLength(1);
    expect(statSync(today()).mode & 0o777).toBe(0o600);
    expect(statSync(at("copies")).mode & 0o777).toBe(0o700);
    expect(existsSync(at("copies/last-success"))).toBe(true);
    expect(readdirSync(at("memory"))).toEqual([]);

    writeFileSync(at("export.sql"), zstdDecompressSync(unlock(today())));
    const back = spawnSync(process.execPath, [
      join(repo, "scripts/put-back.mjs"),
      at("export.sql"),
      at("back.sql"),
    ]);
    expect(String(back.stderr)).toBe("");
    // The export itself does not go in; if that ever changes, put-back.mjs can go.
    expect(() => wrangler("new", "d1", "execute", "DB", "--local", "--file", at("export.sql"))).toThrow();
    rmSync(at("new/.wrangler"), { recursive: true, force: true });

    wrangler("new", "d1", "execute", "DB", "--local", "--file", at("back.sql"));
    wrangler("new", "d1", "export", "DB", "--local", "--output", at("again.sql"));
    const same = spawnSync(
      process.execPath,
      [join(repo, "scripts/put-back.mjs"), "--compare", at("export.sql"), at("again.sql")],
      { encoding: "utf8" },
    );
    expect(same.stderr).toBe("");
    // The awkward notes and both pictures came through whole.
    expect(same.stdout).toMatch(/^\d\d tables, \d\d+ rows, no difference/);
    const again = core.open(readFileSync(at("again.sql"), "utf8")) as DatabaseSync;
    expect(again.prepare("select length(screenshot) as s, length(picture) as p from feedback").get()).toEqual(
      {
        s: 400_000,
        p: 400_000,
      },
    );
    expect(again.prepare("select note from spend where id like 'spend _%' order by rowid").all()).toEqual(
      expect.arrayContaining(NOTES.map((note) => ({ note }))),
    );
    // The next release has nothing to migrate.
    expect(String(wrangler("new", "d1", "migrations", "list", "DB", "--local"))).toContain(
      "No migrations to apply",
    );
  });

  it("keeps the good copy, says why, and leaves nothing open when a run fails", () => {
    const good = readFileSync(today());
    const check = (run: { status: number | null }, words: RegExp) => {
      expect(run.status).not.toBe(0);
      expect(readFileSync(at("copies/last-error"), "utf8")).toMatch(words);
      expect(readFileSync(today()).equals(good)).toBe(true);
      expect(readdirSync(at("memory"))).toEqual([]);
    };
    check(copy({ SETASIDE_COPY_RECIPIENT: "" }), /not an age public key/);
    check(copy({ XDG_RUNTIME_DIR: "" }), /no private folder/);

    // An export that fails is tried again, then given up.
    const none = copy({ SETASIDE_COPY_WAITS: "0,0" }, "nowhere");
    expect(none.stdout.match(/trying again/g)).toHaveLength(2);
    check(none, /^export: /);

    // A database that lost a table is never kept as today's copy.
    cpSync(at("live/.wrangler"), at("saved"), { recursive: true });
    wrangler("live", "d1", "execute", "DB", "--local", "--command", "DROP TABLE card");
    check(copy(), /not whole: .*no table card/);
    rmSync(at("live/.wrangler"), { recursive: true });
    cpSync(at("saved"), at("live/.wrangler"), { recursive: true });

    // A good run after it takes the note away.
    expect(copy().status).toBe(0);
    expect(existsSync(at("copies/last-error"))).toBe(false);
  });

  it("deletes the open export when it is stopped half-way", async () => {
    const run = spawn(
      process.execPath,
      [join(repo, "scripts/safe-copy.mjs"), "--local", "--config", at("live", "wrangler.jsonc")],
      { env },
    );
    const ended = new Promise((done) => run.on("close", done));
    while (readdirSync(at("memory")).length === 0) await new Promise((r) => setTimeout(r, 20));
    // wrangler has a second process that does the work; both must be gone, or it could write after the clean-up.
    const under = (pid: number): number[] =>
      readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
        .split(" ")
        .filter(Boolean)
        .flatMap((p) => [Number(p), ...under(Number(p))]);
    let started: number[] = [];
    while (started.length < 2) {
      await new Promise((r) => setTimeout(r, 20));
      started = under(run.pid as number);
    }
    run.kill("SIGTERM");
    expect(await ended).toBe(143);
    const alive = started.filter(
      (p) => existsSync(`/proc/${p}/stat`) && !/\) Z /.test(readFileSync(`/proc/${p}/stat`, "utf8")),
    );
    expect(alive).toEqual([]);
    expect(readdirSync(at("memory"))).toEqual([]);
    expect(readFileSync(at("copies/last-error"), "utf8")).toBe("stopped (SIGTERM)\n");
  });
});
