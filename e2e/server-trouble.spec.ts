import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: the server has a hiccup (SAB-142, spec 11). It answers GET /api/current with an error: the phone's
// saved copy is shown, says from when, never says offline, and Try again gets new numbers.

const CURRENT = "**/api/current";

/** The app is opened again after being in the background: it loads the numbers again. */
const comeBack = (page: Page) =>
  page.evaluate("document.dispatchEvent(new Event('visibilitychange'))") as Promise<void>;

const fail = (page: Page, status: number) =>
  page.route(CURRENT, (route) => route.fulfill({ status, json: { error: "made_up" } }));

test("a server error with Today open says the numbers are old, and Try again clears it", async ({ page }) => {
  await signInFreshToToday(page);
  const allowance = (await page.getByTestId("allowance").textContent()) as string;
  await expect(page.getByTestId("stale")).toHaveCount(0);

  await fail(page, 500);
  await comeBack(page);
  const bar = page.getByTestId("stale");
  await expect(bar).toContainText("Couldn't get new numbers · last updated just now");
  await expect(page.getByTestId("last-updated")).toHaveText("Last updated just now");
  await expect(page.getByTestId("allowance")).toHaveText(allowance);
  await expect(page.getByTestId("offline")).toHaveCount(0);

  // Still failing: it stays.
  await bar.getByRole("button", { name: "Try again" }).click();
  await expect(bar.getByRole("button", { name: "Try again" })).toBeEnabled();

  await page.unroute(CURRENT);
  await bar.getByRole("button", { name: "Try again" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("last-updated")).toHaveCount(0);
});

test("opened during a server error it shows the saved copy, on every tab", async ({ page }) => {
  await signInFreshToToday(page);
  const allowance = (await page.getByTestId("allowance").textContent()) as string;

  await fail(page, 503);
  await page.reload();
  await expect(page.getByTestId("allowance")).toHaveText(allowance);
  await expect(page.getByTestId("stale")).toContainText("Couldn't get new numbers");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Plan" }).click();
  await expect(page.getByRole("heading", { name: "Plan" })).toBeVisible();
  await expect(page.getByTestId("stale")).toBeVisible();
});

test("opened while every call fails, the sign-in check too, it shows the saved copy", async ({ page }) => {
  await signInFreshToToday(page);
  await page.route("**/api/**", (route) => route.fulfill({ status: 500, json: { error: "made_up" } }));
  await page.reload();
  await expect(page.getByTestId("allowance")).toBeVisible();
  await expect(page.getByTestId("stale")).toContainText("Couldn't get new numbers");
});

test("with no saved copy it says it couldn't load", async ({ page }) => {
  await signInFreshToToday(page);
  await fail(page, 500);
  await page.evaluate("localStorage.removeItem('setaside.copy')");
  await page.reload();
  await expect(page.getByText("Couldn't load.")).toBeVisible();
  await page.unroute(CURRENT);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("allowance")).toBeVisible();
});

for (const status of [401, 403])
  test(`a ${status} shows no old numbers and removes the copy`, async ({ page }) => {
    await signInFreshToToday(page);
    await fail(page, status);
    await comeBack(page);
    await expect(page.getByTestId("allowance")).toHaveCount(0);
    await expect(page.getByTestId("stale")).toHaveCount(0);
    expect(await page.evaluate("localStorage.getItem('setaside.copy')")).toBeNull();
  });

test("a session that ended while the app was open asks to sign in", async ({ page, context }) => {
  await signInFreshToToday(page);
  await context.clearCookies();
  await comeBack(page);
  await expect(page.getByRole("button", { name: "Sign in as demo user" })).toBeVisible();
  await expect(page.getByTestId("allowance")).toHaveCount(0);
});

test("an older answer that comes late does not replace a newer one", async ({ page }) => {
  await signInFreshToToday(page);
  const allowance = (await page.getByTestId("allowance").textContent()) as string;
  // The first load is held and then answered with other (older) numbers; the second is answered at once.
  const real = await (await page.request.get("/api/current")).json();
  let calls = 0;
  let release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  await page.route(CURRENT, async (route) => {
    if (++calls > 1) return route.continue();
    await held;
    await route.fulfill({ json: { ...real, incomes: [] } });
  });
  await comeBack(page);
  await expect.poll(() => calls).toBe(1);
  const newer = page.waitForResponse(CURRENT);
  await comeBack(page);
  expect((await newer).ok()).toBe(true);
  const older = page.waitForResponse(CURRENT);
  release();
  await (await older).finished();
  // Give a wrong answer the time to show.
  await page.waitForTimeout(500);
  await expect(page.getByTestId("allowance")).toHaveText(allowance);
});
