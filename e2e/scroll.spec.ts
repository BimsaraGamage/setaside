import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// SAB-145: a tab or page opens at its top, not where the last one was scrolled to; going back to one, by
// "← Back" or the browser's own Back, returns to where it was left.

/** `GET /api/past` with twelve made-up cycles. */
const MADE_UP = {
  cycles: Array.from({ length: 12 }, (_, i) => ({
    id: `made-up-${i}`,
    startedOn: `2024-${String(12 - i).padStart(2, "0")}-01`,
    nextStartedOn: `2024-${String(12 - i).padStart(2, "0")}-28`,
    incomes: [{ kind: "salary", currency: "LKR", amountMinor: 100_000_00 }],
    spends: [{ currency: "LKR", amountMinor: 40_000_00 }],
    closes: [],
  })),
};

// A low screen, so a new user's short pages scroll too.
test.use({ viewport: { width: 390, height: 300 } });

const at = (page: Page) => page.evaluate<number>("Math.round(window.scrollY)");
/** Scrolls down and gives how far it got. */
async function scrollDown(page: Page, y: number) {
  await page.evaluate(`window.scrollTo(0, ${y})`);
  const got = await at(page);
  expect(got).toBeGreaterThan(40);
  return got;
}

test("a tab or page opens at its top; going back returns to where he was", async ({ page }) => {
  await signInFreshToToday(page);
  const tab = (name: string) =>
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();

  // Settings scrolled, then Plan: Plan starts at its top.
  await tab("Settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const settings = await scrollDown(page, 400);
  await tab("Plan");
  await expect(page).toHaveURL(/#Plan$/);
  await expect.poll(() => at(page)).toBe(0);

  // The browser's own Back: Settings where it was. The tab tapped again: its top.
  await page.goBack();
  await expect(page).toHaveURL(/#Settings$/);
  await expect.poll(() => at(page)).toBe(settings);
  // Its parts that load again above that spot don't move it.
  await page.waitForLoadState("networkidle");
  expect(await at(page)).toBe(settings);
  await tab("Money");
  await expect(page).toHaveURL(/#Money$/);
  await expect.poll(() => at(page)).toBe(0);
  await tab("Settings");
  await expect(page).toHaveURL(/#Settings$/);
  await expect.poll(() => at(page)).toBe(0);

  // A page opened from a scrolled tab starts at its top; "← Back" returns to the spot, after a reload too.
  await tab("Money");
  // The address changes before the screen is drawn: scroll only once Money is there
  // (level 1: Settings has a "Money" part).
  await expect(page.getByRole("heading", { name: "Money", exact: true, level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const money = await scrollDown(page, 200);
  await page.evaluate("window.location.hash = 'People'");
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
  await expect.poll(() => at(page)).toBe(0);
  await page.reload();
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page).toHaveURL(/#Money$/);
  await expect.poll(() => at(page)).toBe(money);
});

test("going back to a list that loads again waits for it", async ({ page }) => {
  await signInFreshToToday(page);
  await page.goto("/#Past");
  await expect(page.getByTestId("day-check-link")).toBeVisible();
  // Past cycles made up: a long list, slow to come.
  await page.route("**/api/past", async (route) => {
    await new Promise((done) => setTimeout(done, 400));
    await route.fulfill({ json: MADE_UP });
  });
  await page.reload();
  await expect(page.getByTestId("past-cycle")).toHaveCount(12);
  const past = await scrollDown(page, 500);
  await page.evaluate("window.location.hash = 'DayCheck'");
  await expect(page.getByRole("heading", { name: "Day check" })).toBeVisible();
  await expect.poll(() => at(page)).toBe(0);
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("past-cycle")).toHaveCount(12);
  await expect.poll(() => at(page)).toBe(past);
});
