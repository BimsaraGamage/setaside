import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: an open app picks up a new release by itself (SAB-92, spec 11). A newer release is faked by
// answering every API call with a later build than the page's; coming back to the front is the
// visibilitychange event the phone sends when the app is opened again.

// A request still on its way through the route when a test ends must not fail the run.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

/** Every API answer from now on names a build far in the future. */
async function newReleaseLive(page: Page) {
  await page.route("**/api/**", async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      response: res,
      headers: { ...res.headers(), "x-setaside-build": "99999999999999" },
    });
  });
}

/** The page's document (the journeys are typed without the DOM). */
type Page$ = { document: { dispatchEvent(e: Event): boolean } };

async function backToTheFront(page: Page) {
  await page.evaluate(() =>
    (globalThis as unknown as Page$).document.dispatchEvent(new Event("visibilitychange")),
  );
}

/** Counts the page's loads from now on (a reload is one more). */
function countLoads(page: Page) {
  const seen = { loads: 0 };
  page.on("load", () => {
    seen.loads += 1;
  });
  return seen;
}

test("on Today it reloads by itself when it comes back to the front, once", async ({ page }) => {
  await signInFreshToToday(page);
  await expect(page.getByTestId("new-version")).toHaveCount(0);
  const seen = countLoads(page);
  await newReleaseLive(page);

  await backToTheFront(page);
  await expect.poll(() => seen.loads).toBe(1);
  await expect(page.getByTestId("allowance")).toBeVisible();

  // Still "older" after the reload (the fake never ends): no second reload, the bar instead.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Plan" }).click();
  await expect(page.getByTestId("new-version")).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();
  await backToTheFront(page);
  await page.waitForTimeout(1000);
  expect(seen.loads).toBe(1);
});

test("with the spend sheet open it waits: what was typed stays, Update reloads", async ({ page }) => {
  await signInFreshToToday(page);
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await sheet.getByLabel("Note").fill("Half typed");
  const seen = countLoads(page);
  await newReleaseLive(page);

  await backToTheFront(page);
  await expect(page.getByTestId("new-version")).toBeVisible();
  expect(seen.loads).toBe(0);
  await expect(sheet.getByLabel("Note")).toHaveValue("Half typed");

  await sheet.getByRole("button", { name: "Close" }).click();
  await page.getByTestId("new-version").getByRole("button", { name: "Update" }).click();
  await expect.poll(() => seen.loads).toBe(1);
  await expect(page.getByTestId("allowance")).toBeVisible();
});
