// Puts a safe copy back (ticket SAB-155, docs/self-hosting.md "Putting a copy back"). Changes no database itself.
//
//   node scripts/put-back.mjs <export.sql> <back.sql>           makes the file an empty D1 takes
//   node scripts/put-back.mjs --compare <one.sql> <other.sql>   two exports: the same data or not
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { counts, differences, open, putBackSql } from "./safe-copy-core.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { compare: { type: "boolean", default: false } },
});
if (positionals.length !== 2) {
  console.error("usage: put-back.mjs <export.sql> <back.sql> | put-back.mjs --compare <one.sql> <other.sql>");
  process.exit(2);
}
const [from, to] = positionals;

try {
  const db = open(readFileSync(from, "utf8"));
  const sql = values.compare ? readFileSync(to, "utf8") : putBackSql(db);
  const differ = differences(db, open(sql));
  if (differ.length) throw new Error(`not the same:\n${differ.join("\n")}`);
  // Private, and never over a file that is already there.
  if (!values.compare) writeFileSync(to, sql, { mode: 0o600, flag: "wx" });
  const { tables, rows } = counts(db);
  console.log(`${tables} tables, ${rows} rows, no difference`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
