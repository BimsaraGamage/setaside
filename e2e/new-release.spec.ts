import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: an open app picks up a new release by itself (SAB-92, spec 11). A newer release is faked by
// answering every API call with a later build than the page's; coming back to the front is the
// visibilitychange event the phone sends when the app is opened again.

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

/** The page's globals this journey touches (the journeys are typed without the DOM). */
type Page$ = { loadMark?: number; document: { dispatchEvent(e: Event): boolean } };

async function backToTheFront(page: Page) {
  await page.evaluate(() =>
    (globalThis as unknown as Page$).document.dispatchEvent(new Event("visibilitychange")),
  );
}

/** Marks this page load; the mark is gone after a reload. */
async function markLoad(page: Page) {
  await page.evaluate(() => {
    (globalThis as unknown as Page$).loadMark = 1;
  });
}
const reloaded = (page: Page) => page.evaluate(() => !(globalThis as unknown as Page$).loadMark);

test("on Today it reloads by itself when it comes back to the front, once", async ({ page }) => {
  await signInFreshToToday(page);
  await expect(page.getByTestId("new-version")).toHaveCount(0);
  await markLoad(page);
  await newReleaseLive(page);

  await backToTheFront(page);
  await expect.poll(() => reloaded(page)).toBe(true);
  await expect(page.getByTestId("allowance")).toBeVisible();

  // Still "older" after the reload (the fake never ends): no second reload, the bar instead.
  await markLoad(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Plan" }).click();
  await expect(page.getByTestId("new-version")).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();
  await backToTheFront(page);
  await page.waitForTimeout(500);
  expect(await reloaded(page)).toBe(false);
});

test("with the spend sheet open it waits: what was typed stays, Update reloads", async ({ page }) => {
  await signInFreshToToday(page);
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await sheet.getByLabel("Note").fill("Half typed");
  await markLoad(page);
  await newReleaseLive(page);

  await backToTheFront(page);
  await expect(page.getByTestId("new-version")).toBeVisible();
  expect(await reloaded(page)).toBe(false);
  await expect(sheet.getByLabel("Note")).toHaveValue("Half typed");

  await sheet.getByRole("button", { name: "Close" }).click();
  await page.getByTestId("new-version").getByRole("button", { name: "Update" }).click();
  await expect.poll(() => reloaded(page)).toBe(true);
  await expect(page.getByTestId("allowance")).toBeVisible();
});
