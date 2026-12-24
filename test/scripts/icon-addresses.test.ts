import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { appIcons, iconFaults, withIconAddresses } from "../../scripts/icon-addresses";

// SAB-174: installed phones kept the old icon, because the new picture had the old one's address.
let dir: string;
const file = (name: string) => path.join(dir, name);
const PAGES = { "index.html": "index.html", "sw.js": "src/service-worker.js" };

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "setaside-icons-"));
  cpSync("public", dir, { recursive: true });
  for (const [name, from] of Object.entries(PAGES)) cpSync(from, file(name));
});
afterEach(() => rmSync(dir, { recursive: true }));

/** What the build does to the page, the manifest and the service worker. */
function build() {
  const icons = appIcons("public");
  for (const { name, picture } of icons) writeFileSync(file(name), picture);
  for (const name of [...Object.keys(PAGES), "manifest.webmanifest"]) {
    writeFileSync(file(name), withIconAddresses(readFileSync(file(name), "utf8"), icons));
  }
}

test("with the build's addresses all icons are right; with the plain ones they are not", () => {
  expect(iconFaults(dir)).toContain("manifest.webmanifest uses /icon-192.png");
  build();
  expect(iconFaults(dir)).toEqual([]);
});

test("a picture that changed under its old address is caught", () => {
  build();
  writeFileSync(file("icon-192.png"), readFileSync(file("icon-512.png")));
  expect(iconFaults(dir).join("\n")).toMatch(/manifest\.webmanifest uses \/icon-192\.[0-9a-f]{8}\.png/);
});

test("the app stays the same installed app: id, start page and scope", () => {
  expect(JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"))).toMatchObject({
    id: "/",
    start_url: "/",
    scope: "/",
  });
});
