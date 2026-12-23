// The rules of the safe copy (ticket SAB-155): is an export whole, how it goes back in, which copies stay.
// No network, no keys, no paths here; safe-copy.mjs and put-back.mjs bring those.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/** D1 refuses a statement over 100,000 bytes; stay well under it. */
const MAX_STATEMENT = 90_000;
/** Characters per piece of a long text: at most 4 bytes each, and each byte is two letters when written as hex. */
const PIECE = 10_000;
const KEEP_DAYS = 14;
const KEEP_MONTHS = 12;

const q = (name) => `"${name.replaceAll('"', '""')}"`;
const bytes = (text) => Buffer.byteLength(text);

/** A text as SQL that has no NUL character in it: SQLite stops reading a statement there. */
const asHex = (text) => `CAST(X'${Buffer.from(text).toString("hex")}' AS TEXT)`;

/** An export writes a NUL inside a text as it is; one such text would make the whole file unreadable. */
const withoutNul = (sql) =>
  sql.includes("\0")
    ? sql.replace(/"[^"]*"|--[^\n]*|'[^']*(?:''[^']*)*'/g, (part) =>
        part[0] === "'" && part.includes("\0") ? asHex(part.slice(1, -1).replaceAll("''", "'")) : part,
      )
    : sql;

/** What SQLite may be quoted on. Its full words can hold a piece of somebody's text, and they end up in a log. */
const SAFE_WORDS = [
  "unrecognized token",
  "syntax error",
  "incomplete input",
  "no such table",
  "no such column",
  "already exists",
  "constraint failed",
];

/** Opens an export (or any SQL text) in memory. */
export function open(sql) {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try {
    db.exec(withoutNul(sql));
  } catch (e) {
    db.close();
    const words = SAFE_WORDS.find((w) => String(e.message).includes(w)) ?? "another error";
    throw new Error(`the export does not load: ${words} (SQLite ${e.errcode ?? "?"})`);
  }
  return db;
}

/** Everything the database is made of, less what SQLite and Cloudflare add themselves. */
const objects = (db) =>
  db
    .prepare(
      `select type, name, sql from sqlite_master where sql is not null
       and name not like 'sqlite!_%' escape '!' and name not like '!_cf!_%' escape '!' order by type, name`,
    )
    .all();

const tablesOf = (db) => objects(db).filter((o) => o.type === "table");

function rowsOf(db, table) {
  const all = db.prepare(`select * from ${q(table)}`);
  all.setReadBigInts(true);
  return all;
}

/**
 * What is wrong with an opened export; an empty list when it is whole. `migrations`: name → SQL of every migration
 * file. What must be there comes from the migrations the export says it has had, not from the newest code: code can be
 * merged days before it is released. Indexes are last in an export, so a missing one also gives away a cut-off file.
 */
export function checkCopy(db, migrations) {
  const problems = [];
  const have = new Set(objects(db).map((o) => `${o.type} ${o.name}`));
  if (!have.has("table d1_migrations")) return ["no table d1_migrations"];

  const applied = db
    .prepare("select name from d1_migrations order by id")
    .all()
    .map((r) => r.name);
  const known = applied.filter((name) => migrations.has(name));
  if (known.length === 0) problems.push("no known migration in it");
  const should = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try {
    for (const name of known) should.exec(migrations.get(name));
    for (const o of objects(should)) {
      if (!have.has(`${o.type} ${o.name}`)) problems.push(`no ${o.type} ${o.name}`);
    }
  } finally {
    should.close();
  }

  const integrity = db.prepare("pragma integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok")
    problems.push("integrity check failed");
  const broken = db.prepare("pragma foreign_key_check").all().length;
  if (broken) problems.push(`${broken} rows point to a row that is not there`);
  if (have.has("table user") && db.prepare("select count(*) as n from user").get().n === 0) {
    problems.push("no user in it");
  }
  return problems;
}

/** Tables and rows, for the log: counts only, never what is in them. */
export function counts(db) {
  const tables = tablesOf(db);
  const rows = tables.reduce((n, t) => n + db.prepare(`select count(*) as n from ${q(t.name)}`).get().n, 0);
  return { tables: tables.length, rows };
}

function literal(value) {
  if (value === null) return "NULL";
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString("hex")}'`;
  if (typeof value === "bigint") return String(value);
  // A real number stays one: SQLite would read "5" back as an integer in a column with no type.
  if (typeof value === "number") return Number.isInteger(value) ? value.toExponential() : String(value);
  if (value.includes("\0")) return asHex(value);
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * The SQL that puts an opened export into an **empty** D1. The export itself does not go back in: it lists tables by
 * name, so a row can come before the table it points to ("no such table"), and a row with a picture is longer than
 * D1's statement limit. Here: tables with parents first, their rows, long texts added in pieces, then the indexes.
 * The d1_migrations rows come along, so later releases migrate as usual.
 */
export function putBackSql(db) {
  const all = objects(db);
  const tables = new Map(all.filter((o) => o.type === "table").map((t) => [t.name, t.sql]));
  const out = ["PRAGMA defer_foreign_keys=TRUE;"];

  const order = [];
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name) || !tables.has(name)) return;
    seen.add(name);
    for (const f of db.prepare(`pragma foreign_key_list(${q(name)})`).all()) visit(f.table);
    order.push(name);
  };
  for (const name of tables.keys()) visit(name);

  const add = (statement, table) => {
    if (bytes(statement) > MAX_STATEMENT) throw new Error(`${table}: a row too long to put back`);
    out.push(statement);
  };
  for (const name of order) add(`${tables.get(name)};`, name);
  for (const name of order) {
    const cols = db.prepare(`pragma table_info(${q(name)})`).all();
    const key = cols.filter((c) => c.pk).map((c) => c.name);
    const list = cols.map((c) => q(c.name)).join(",");
    for (const row of rowsOf(db, name).iterate()) {
      const values = new Map(cols.map((c) => [c.name, literal(row[c.name])]));
      const insert = () => `INSERT INTO ${q(name)} (${list}) VALUES (${[...values.values()].join(",")});`;
      const later = [];
      // Longest text first, until the row fits; those are added after it, piece by piece.
      const texts = cols
        .map((c) => c.name)
        .filter((c) => typeof row[c] === "string" && !key.includes(c))
        .sort((a, b) => bytes(values.get(b)) - bytes(values.get(a)));
      while (key.length && texts.length && bytes(insert()) > MAX_STATEMENT) {
        const c = texts.shift();
        values.set(c, "''");
        later.push(c);
      }
      add(insert(), name);
      const where = key.map((k) => `${q(k)} = ${literal(row[k])}`).join(" AND ");
      for (const c of later) {
        const chars = [...row[c]];
        for (let i = 0; i < chars.length; i += PIECE) {
          const piece = literal(chars.slice(i, i + PIECE).join(""));
          add(`UPDATE ${q(name)} SET ${q(c)} = ${q(c)} || ${piece} WHERE ${where};`, name);
        }
      }
    }
  }
  for (const o of all) if (o.type !== "table") add(`${o.sql};`, o.name);
  return `${out.join("\n")}\n`;
}

/** What differs between two opened databases, by table; an empty list when nothing does. Never shows a value. */
export function differences(a, b) {
  const found = [];
  const shape = (db) => new Map(objects(db).map((o) => [`${o.type} ${o.name}`, o.sql.replace(/\s+/g, " ")]));
  const [sa, sb] = [shape(a), shape(b)];
  for (const name of new Set([...sa.keys(), ...sb.keys()])) {
    if (sa.get(name) !== sb.get(name)) found.push(`${name}: not the same shape`);
  }
  // Each value with its kind, so 5, 5.0 and "5" are three different ones.
  const kind = (v) =>
    v instanceof Uint8Array ? ["blob", Buffer.from(v).toString("hex")] : [typeof v, String(v)];
  const print = (db, table) => {
    const cols = db
      .prepare(`pragma table_info(${q(table)})`)
      .all()
      .map((c) => c.name)
      .sort();
    const rows = [];
    for (const r of rowsOf(db, table).iterate()) {
      rows.push(
        createHash("sha256")
          .update(JSON.stringify(cols.map((c) => kind(r[c]))))
          .digest("hex"),
      );
    }
    return rows.sort();
  };
  for (const { name } of tablesOf(a)) {
    if (!sb.has(`table ${name}`)) continue;
    const [ra, rb] = [print(a, name), print(b, name)];
    if (ra.join() !== rb.join()) found.push(`${name}: rows differ (${ra.length} and ${rb.length})`);
  }
  return found;
}

const COPY = /^(\d{4}-\d{2})-\d{2}\.sql\.zst\.age$/;

/**
 * The copies that may go, given every file name in the folder: all but the newest 14 and the first one of each of the
 * newest 12 months. The first, not the last: it is the one most likely from before a mistake found late.
 * A file that is not a copy is never named.
 */
export function mayGo(names) {
  const copies = names.filter((n) => COPY.test(n)).sort();
  const keep = new Set(copies.slice(-KEEP_DAYS));
  const firsts = new Map();
  for (const n of copies) {
    const month = COPY.exec(n)[1];
    if (!firsts.has(month)) firsts.set(month, n);
  }
  for (const n of [...firsts.values()].slice(-KEEP_MONTHS)) keep.add(n);
  return copies.filter((n) => !keep.has(n));
}

/** The copy's file name for a day, by this computer's clock. */
export function copyName(date) {
  const two = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}.sql.zst.age`;
}

/** An error's words without web addresses: wrangler prints a link that hands out the whole export for an hour. */
export const withoutLinks = (text) => text.replace(/https?:\/\/\S+/g, "<link>");
