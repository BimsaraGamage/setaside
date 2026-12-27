// The laptop helper's key (SAB-187, ADR 0009). An account has a helper only once this has made its key.
//
//   npm run helper-key -- --email <address> --out <file>   makes the key; a key it had stops working
//   npm run helper-key -- --email <address> --remove       turns the helper off and removes its asks
//   … --local                                              the local database (npm run dev) instead
//
// The key goes only into <file> (new, readable by you alone); the database keeps its hash.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { checkHelperKey, giveSql, newHelperKey, removeSql } from "./helper-key-core.mjs";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    out: { type: "string" },
    remove: { type: "boolean", default: false },
    local: { type: "boolean", default: false },
  },
});
const problems = checkHelperKey(values);
if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}

/** Runs one SQL command with wrangler on the D1 database `DB`; returns its rows. */
function d1(command) {
  const where = values.local ? "--local" : "--remote";
  const args = ["wrangler", "d1", "execute", "DB", where, "--json", "--command", command];
  const out = execFileSync("npx", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(out).flatMap((r) => r.results ?? []);
}

if (values.remove) {
  const gone = removeSql(values.email).flatMap((sql) => d1(sql));
  console.log(gone.length ? "Helper turned off." : "That account had no helper key.");
} else {
  const key = newHelperKey();
  // The file first: a key in the database that nobody holds would only have to be made again.
  writeFileSync(values.out, `${key}\n`, { mode: 0o600, flag: "wx" });
  let made = [];
  try {
    made = d1(giveSql(values.email, key));
  } finally {
    if (!made.length) rmSync(values.out);
  }
  if (!made.length) {
    console.error("No account with that email.");
    process.exit(1);
  }
  console.log(`Helper key written to ${values.out}.`);
}
