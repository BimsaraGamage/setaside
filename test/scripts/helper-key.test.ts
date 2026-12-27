import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript script, no types
import * as core from "../../scripts/helper-key-core.mjs";

const { checkHelperKey, giveSql, HELPER_KEY_START, newHelperKey, removeSql } = core;

// npm run helper-key (SAB-187, ADR 0009): checked before any SQL.

describe("helper-key", () => {
  it("makes keys of the kind the app takes", () => {
    const check = readFileSync(new URL("../../src/worker/helper-check.ts", import.meta.url), "utf8");
    expect(/HELPER_KEY_START = "([^"]+)"/.exec(check)?.[1]).toBe(HELPER_KEY_START);
    expect(newHelperKey()).toMatch(/^sa_helper_[\w-]{43}$/);
  });

  it("refuses a bad email or file choice", () => {
    expect(checkHelperKey({ email: "a@example.com", out: "k" })).toEqual([]);
    expect(checkHelperKey({ email: "a@example.com", remove: true })).toEqual([]);
    for (const bad of [
      { email: "x' or 1=1 --@example.com", out: "k" },
      { out: "k" },
      { email: "a@example.com" },
      { email: "a@example.com", out: "k", remove: true },
    ])
      expect(checkHelperKey(bad).length).toBeGreaterThan(0);
  });

  it("puts only the hash in the SQL", () => {
    const key = newHelperKey();
    const sql = giveSql("A@example.com", key, 1);
    expect(sql).not.toContain(key);
    expect(sql).toContain(createHash("sha256").update(key).digest("hex"));
    expect(sql).toContain("'a@example.com'");
    expect(removeSql("a@example.com")).toHaveLength(2);
  });
});
