import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { transformWithOxc } from "vite";

// Journey: opening the app while a release goes out (SAB-139, spec 11). For a moment some servers still run the
// old version and answer a file they do not have with the app's page and status 200. A tiny site stands in for
// the built app, with two releases of one page, one style and one code file; the service worker, the script
// in index.html and keep-files.ts are the real ones.

test.use({ serviceWorkers: "allow" });

type Release = "old" | "new";
const worker = readFileSync("src/service-worker.js", "utf8");
let keepFiles = "";
test.beforeAll(async () => {
  const path = "src/client/keep-files.ts";
  keepFiles = (await transformWithOxc(readFileSync(path, "utf8"), path)).code;
});
const html = readFileSync("index.html", "utf8");
const guard = html.slice(html.indexOf("<script>"), html.indexOf("</script>") + "</script>".length);

const css = (r: Release) => `/assets/index-${r}.css`;
const js = (r: Release) => `/assets/index-${r}.js`;

function site(r: Release): Record<string, [type: string, body: string]> {
  const page = `<!doctype html><html><head><title>x</title>${guard}
    <script type="module" crossorigin src="${js(r)}"></script>
    <link rel="stylesheet" crossorigin href="${css(r)}"></head><body></body></html>`;
  const sw = worker
    .replace('"__VERSION__"', `"${r}"`)
    .replace('"__FILES__"', JSON.stringify([css(r), js(r)]));
  return {
    "/": ["text/html", page],
    "/sw.js": ["text/javascript", sw],
    [css(r)]: ["text/css", "body { color: rgb(1, 2, 3); }"],
    [js(r)]: [
      "text/javascript",
      `${keepFiles}
       document.body.dataset.runs = "${r}";
       keepFiles();`,
    ],
  };
}

let server: Server;
let url: string;
let live: Release;
/** How many more times a path is answered by a server still (or already) on the other release. */
let wrong: Record<string, number>;
/** How long the service worker's file takes to come (a slow connection). */
let workerWait: number;
/** The page and the service worker's file, in the order they were asked for. */
let asked: string[];

test.beforeEach(async () => {
  expect(guard).toContain("setaside-load-tries");
  live = "old";
  wrong = {};
  workerWait = 0;
  asked = [];
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    let from = live;
    if ((wrong[path] ?? 0) > 0) {
      wrong[path] = (wrong[path] ?? 0) - 1;
      from = live === "new" ? "old" : "new";
    }
    const files = site(from);
    const [type, body] = files[path] ?? (files["/"] as [string, string]);
    if (path === "/" || path === "/sw.js") asked.push(path);
    const answer = () => {
      res.writeHead(200, { "content-type": type, "cache-control": "public, max-age=0, must-revalidate" });
      res.end(body);
    };
    if (path === "/sw.js" && workerWait) setTimeout(answer, workerWait);
    else answer();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

test.afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

// The journeys are typed without the DOM: the little of it used here.
type Dom = {
  document: { body: { dataset: { runs?: string } } };
  getComputedStyle(el: unknown): { color: string };
  navigator: { serviceWorker: { ready: Promise<unknown> } };
  caches: {
    keys(): Promise<string[]>;
    open(k: string): Promise<{
      keys(): Promise<{ url: string }[]>;
      match(r: unknown): Promise<{ headers: { get(n: string): string } }>;
    }>;
  };
};

const look = (page: Page) =>
  page.evaluate(() => {
    const w = globalThis as unknown as Dom;
    const styled = w.getComputedStyle(w.document.body).color === "rgb(1, 2, 3)";
    return `${w.document.body.dataset.runs ?? "nothing"} ${styled ? "styled" : "unstyled"}`;
  });

/** Everything kept, as "cache path type". */
const keptFiles = (page: Page) =>
  page.evaluate(async () => {
    const { caches } = globalThis as unknown as Dom;
    const out: string[] = [];
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      for (const r of await cache.keys()) {
        const type = (await cache.match(r)).headers.get("content-type");
        out.push(`${key} ${new URL(r.url).pathname} ${type}`);
      }
    }
    return out.sort();
  });

const keptOf = (r: Release) => [
  `setaside-${r} / text/html`,
  `setaside-${r} ${css(r)} text/css`,
  `setaside-${r} ${js(r)} text/javascript`,
];

/** The old release was used on this phone before, so its service worker runs; then the new one goes out. */
async function usedBeforeThenReleased(context: BrowserContext) {
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => (globalThis as unknown as Dom).navigator.serviceWorker.ready);
  await page.reload();
  expect(await look(page)).toBe("old styled");
  await page.close();
  live = "new";
}

for (const times of [1, 2]) {
  for (const [what, path] of [
    ["styling", css("new")],
    ["code", js("new")],
  ] as const) {
    test(`the new ${what} answered with the old page ${times}×: the new app opens whole`, async ({
      context,
    }) => {
      await usedBeforeThenReleased(context);
      wrong[path] = times;
      const page = await context.newPage();
      await page.goto(url);
      expect(await look(page)).toBe("new styled");
      await page.reload();
      expect(await look(page)).toBe("new styled");
    });
  }
}

test("the new styling never comes: the kept release opens whole, and the new one once it is there", async ({
  context,
}) => {
  await usedBeforeThenReleased(context);
  wrong[css("new")] = 1000;
  const page = await context.newPage();
  await page.goto(url);
  // Polled: seen unstyled here once in Safari on a very busy computer, cause not found; the page then loads itself again.
  await expect.poll(() => look(page).catch(() => "loading"), { timeout: 15_000 }).toBe("old styled");
  wrong = {};
  await page.reload();
  expect(await look(page)).toBe("new styled");
});

test("wrong answers during the install are never kept", async ({ context }) => {
  await usedBeforeThenReleased(context);
  const page = await context.newPage();
  await page.goto(url);
  // The new worker is installing now, or about to: its own requests get the old page.
  wrong = { "/": 1, [css("new")]: 1, [js("new")]: 1 };
  await expect
    .poll(() => keptFiles(page), { timeout: 20_000 })
    .toEqual(expect.arrayContaining(keptOf("new")));
  for (const line of await keptFiles(page))
    expect(line).toMatch(/ \/ text\/html$|\.css text\/css$|\.js text\/javascript$/);
  await context.setOffline(true);
  await page.reload();
  expect(await look(page)).toBe("new styled");
});

test("the new worker runs and a server still gives the old page: whole", async ({ context }) => {
  await usedBeforeThenReleased(context);
  const page = await context.newPage();
  await page.goto(url);
  await expect
    .poll(() => keptFiles(page), { timeout: 20_000 })
    .toEqual(expect.arrayContaining(keptOf("new")));
  wrong["/"] = 1;
  await page.reload();
  expect(await look(page)).toMatch(/^(old|new) styled$/);
});

for (const [what, path] of [
  ["styling", css("new")],
  ["code", js("new")],
] as const) {
  test(`first visit, the ${what} answered with the old page twice: it loads itself again`, async ({
    page,
  }) => {
    live = "new";
    wrong[path] = 2;
    await page.goto(url);
    await expect.poll(() => look(page).catch(() => "loading"), { timeout: 10_000 }).toBe("new styled");
  });
}

test("first visit, a page about to load itself again does not start the service worker", async ({ page }) => {
  live = "new";
  wrong[css("new")] = 1;
  // The worker's file would come just as the page is left: Safari then never installs it (SAB-179).
  workerWait = 280;
  await page.goto(url);
  await expect.poll(() => look(page).catch(() => "loading"), { timeout: 10_000 }).toBe("new styled");
  await page.evaluate(() => (globalThis as unknown as Dom).navigator.serviceWorker.ready);
  expect(asked.slice(0, 3)).toEqual(["/", "/", "/sw.js"]);
});

test("first visit, the styling never comes: it stops trying after five times", async ({ page }) => {
  test.setTimeout(60_000);
  live = "new";
  wrong[css("new")] = 1000;
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });
  // No service worker here, or it would answer the later loads.
  await page.route("**/sw.js", (route) => route.abort());
  await page.goto(url);
  await expect.poll(() => loads, { timeout: 30_000 }).toBe(6);
  await page.waitForTimeout(3000);
  expect(loads).toBe(6);
});
