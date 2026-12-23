import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: an app left open shows the latest numbers when it comes back to the front (SAB-95). A spend
// saved on another device (a second tab) shows on the first one as soon as it is opened again; coming
// back to the front is the visibilitychange event the phone sends when the app is opened again.

/** The page's document (the journeys are typed without the DOM). */
type Page$ = { document: { dispatchEvent(e: Event): boolean } };

async function backToTheFront(page: Page) {
  await page.evaluate(() =>
    (globalThis as unknown as Page$).document.dispatchEvent(new Event("visibilitychange")),
  );
}

test("a spend saved on another device shows when the app comes back to the front", async ({
  page,
  context,
}) => {
  const note = `Lunch ${Date.now()}`;
  await signInFreshToToday(page);
  const card = page.getByRole("region", { name: "Today's spends" });
  await expect(page.getByTestId("allowance")).toBeVisible();

  // The other device: same user, saves a spend.
  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "Add a spend" }).click();
  const sheet = other.getByRole("dialog", { name: "Add a spend" });
  for (const d of "750") await sheet.getByRole("button", { name: d, exact: true }).click();
  await sheet.getByLabel("Note").fill(note);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(other.getByRole("status")).toContainText("Spend saved");
  await other.close();

  // The first one still shows what it loaded; opened again, it has the spend.
  await expect(card.getByRole("button", { name: `${note} Rs 750` })).toHaveCount(0);
  await backToTheFront(page);
  await expect(card.getByRole("button", { name: `${note} Rs 750` })).toBeVisible();
});
