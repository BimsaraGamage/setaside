import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: a screen fails while drawing (SAB-143, spec 10). It says so, the tabs still work, nothing waiting
// to be sent is lost, and it can be reported. When the whole app fails, a plain page with Reload shows.

// A request still on its way through the route when a test ends must not fail the run.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const CURRENT = "**/api/current";

/** The server's answer with parts of it changed: what a screen draws from is not what it expects. */
const answerWith = (page: Page, change: Record<string, unknown>) =>
  page.route(CURRENT, async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: { ...real, ...change } });
  });

const tabs = (page: Page) => page.getByRole("navigation", { name: "Main" });
const brokenScreen = (page: Page) => page.getByTestId("broken-screen");
const brokenApp = (page: Page) => page.getByTestId("broken-app");
const goTo = (page: Page, hash: string) => page.evaluate(`window.location.hash = ${JSON.stringify(hash)}`);

/** Loads of the page itself, to see that nothing reloads by itself. */
function countLoads(page: Page) {
  const loads = { n: 0 };
  page.on("load", () => {
    loads.n++;
  });
  return loads;
}

test("one broken screen says so, and the tabs still work", async ({ page }) => {
  await signInFreshToToday(page);
  await answerWith(page, { places: null });
  await page.reload();
  const loads = countLoads(page);

  // Money draws the places: it breaks. Plan does not.
  await tabs(page).getByRole("link", { name: "Money" }).click();
  await expect(brokenScreen(page)).toContainText("This screen didn't open");
  await expect(tabs(page).getByRole("link", { name: "Money" })).toHaveAttribute("aria-current", "page");
  await tabs(page).getByRole("link", { name: "Plan" }).click();
  await expect(page.getByRole("heading", { name: "Plan", level: 1 })).toBeVisible();
  await expect(brokenScreen(page)).toHaveCount(0);

  // A page that covers the tabs has the way to Today.
  await goTo(page, "#Places");
  await expect(brokenScreen(page)).toBeVisible();
  await expect(tabs(page)).toBeHidden();
  await brokenScreen(page).getByRole("link", { name: "Go to Today" }).click();
  await expect(page).toHaveURL(/#Today$/);
  await expect(tabs(page)).toBeVisible();
  expect(loads.n).toBe(0);
});

test("good numbers bring a broken screen back, by itself or with Reload", async ({ page }) => {
  await signInFreshToToday(page);
  await answerWith(page, { places: null });
  await page.reload();
  await tabs(page).getByRole("link", { name: "Money" }).click();
  await expect(brokenScreen(page)).toBeVisible();

  // Back to the front, the numbers are loaded again (SAB-95): good this time.
  await page.unroute(CURRENT);
  await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await expect(brokenScreen(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Money", level: 1 })).toBeVisible();

  await answerWith(page, { places: null });
  await page.reload();
  await expect(brokenScreen(page)).toBeVisible();
  await page.unroute(CURRENT);
  await brokenScreen(page).getByRole("button", { name: "Reload" }).click();
  await expect(page.getByRole("heading", { name: "Money", level: 1 })).toBeVisible();
});

test("whichever list is missing, the app is never an empty page", async ({ page }) => {
  test.setTimeout(120_000);
  await signInFreshToToday(page);
  const real = (await (await page.request.get("/api/current")).json()) as Record<string, unknown>;
  const lists = Object.keys(real).filter((k) => Array.isArray(real[k]));
  expect(lists).toEqual(expect.arrayContaining(["commitments", "pots", "spends", "places", "goals"]));
  let broken = 0;
  for (const list of lists) {
    await page.unroute(CURRENT);
    await answerWith(page, { [list]: null });
    await page.reload();
    for (const tab of ["Today", "Plan", "Money", "Commitment/x", "Pot/x", "Card/x", "Goal/x", "Person/x"]) {
      await goTo(page, `#${tab}`);
      // The screen, or the message in its place.
      await expect(page.locator("main :is(h1, h2, p)").first(), `${list} on ${tab}`).toBeVisible();
      if ((await brokenScreen(page).or(brokenApp(page)).count()) > 0) broken++;
    }
  }
  expect(broken).toBeGreaterThan(5);
});

test("a broken screen is reported, with no amount in the error", async ({ page }, info) => {
  await signInFreshToToday(page);
  // Chrome's own words name what it failed on: "Invalid currency code : 45,678". Safari's don't.
  const { settings } = await (await page.request.get("/api/current")).json();
  await answerWith(page, { settings: { ...settings, spendingCurrency: "45,678" } });
  await page.reload();
  await expect(brokenScreen(page)).toBeVisible();
  // On Today already: no way there is offered.
  await expect(brokenScreen(page).getByRole("link", { name: "Go to Today" })).toHaveCount(0);

  await brokenScreen(page).getByRole("button", { name: "Send feedback" }).click();
  const sheet = page.getByRole("dialog", { name: "Send feedback" });
  const words = `Today broke ${info.project.name} ${Date.now()}`;
  await sheet.getByLabel("Feedback").fill(words);
  await sheet.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("status")).toContainText("Thanks, saved");

  const out = info.outputPath("inbox");
  const listed = execFileSync("node", ["scripts/feedback.mjs", "--local", "--out", out], {
    encoding: "utf8",
  });
  const line = listed.split("\n").find((l) => l.includes(words));
  const id = line?.split(/\s+/)[0] ?? "";
  expect(id).toBeTruthy();
  expect(await readdir(join(out, id))).toContain("trail.json");
  const trail = JSON.parse(await readFile(join(out, id, "trail.json"), "utf8")) as {
    kind: string;
    message: string;
    stack?: string;
  }[];
  const error = trail.find((s) => s.kind === "error");
  expect(error?.message).toBeTruthy();
  if (info.project.name === "chromium") expect(error?.message).toContain("99,999");
  expect(error?.stack).toMatch(/\.tsx?/);
  expect(JSON.stringify(trail.filter((s) => s.kind === "error"))).not.toContain("45,678");
  execFileSync("node", ["scripts/feedback.mjs", "--local", "--done", id], { encoding: "utf8" });
});

test("the whole app broken: a plain page, and what waits to be sent is kept", async ({ page }) => {
  await signInFreshToToday(page);
  // A spend the server never gets.
  await page.route("**/api/spends", (route) => route.abort());
  await page.getByRole("button", { name: "Add a spend" }).click();
  const spend = page.getByRole("dialog", { name: "Add a spend" });
  for (const d of "450") await spend.getByRole("button", { name: d, exact: true }).click();
  await spend.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("1 not sent")).toBeVisible();

  // The unsent spend is put in with the server's: with none there, nothing can be drawn.
  await answerWith(page, { spends: null });
  await page.reload();
  await expect(brokenApp(page)).toContainText("Setaside didn't open");
  await expect(brokenApp(page)).toContainText("1 not sent yet, kept on this phone.");
  await page.screenshot({ path: "test-results/broken-app.png" });
  const loads = countLoads(page);
  await page.waitForTimeout(1500);
  expect(loads.n).toBe(0);

  // It can still be reported.
  await brokenApp(page).getByRole("button", { name: "Send feedback" }).click();
  const sheet = page.getByRole("dialog", { name: "Send feedback" });
  await sheet.getByLabel("Feedback").fill("The whole app broke");
  await sheet.getByRole("button", { name: "Send" }).click();
  await expect(brokenApp(page)).toContainText("Thanks, saved");

  // The server is well again: Reload opens the app, and the spend is sent.
  await page.unroute(CURRENT);
  await page.unroute("**/api/spends");
  const sent = page.waitForResponse((r) => r.url().endsWith("/api/spends") && r.status() === 201);
  await brokenApp(page).getByRole("button", { name: "Reload" }).click();
  await sent;
  await expect(page.getByTestId("allowance")).toBeVisible();
  await expect(page.getByText("1 not sent")).toHaveCount(0);
});

test("a broken sheet closes and the screen behind it still works", async ({ page }) => {
  await signInFreshToToday(page);
  // A place's name that can't be drawn: only the sheet shows it. Today reads just its balance.
  await answerWith(page, {
    places: [{ id: "p1", name: {}, currency: "LKR", balanceMinor: 0, archived: false }],
  });
  await page.reload();
  await page.getByRole("button", { name: "Add a spend" }).click();
  const message = page.getByRole("alertdialog", { name: "This didn't open" });
  await expect(message).toBeVisible();
  await message.getByRole("button", { name: "Close" }).click();
  await expect(message).toHaveCount(0);
  await expect(page.getByTestId("allowance")).toBeVisible();
});
