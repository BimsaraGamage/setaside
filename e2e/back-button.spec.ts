import { expect, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// SAB-97: "← Back" goes to the screen the user came from inside the app, never to an old page in the browser's
// history; with nothing walked yet (a link opened in a new tab), to the page's usual parent.

test("back from a person opened on a commitment goes to the commitment, then to Plan", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);

  // Borrowed Rs 20,000 from Kamal, with a payback (a commitment on Plan).
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: "I borrowed" }).click();
  await page.getByLabel("From whom").fill("Kamal");
  await page.getByLabel("Amount (LKR)").fill("20000");
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(page.getByRole("status")).toContainText("Borrowed Rs 20,000 from Kamal");
  await page.getByRole("link", { name: /Kamal/ }).click();
  await page.getByRole("button", { name: "Add a payback" }).click();
  await expect(page.getByRole("status")).toContainText("Payback to Kamal set aside");
  const kamal = page.url();

  // Back walks Kamal → People → Money: the Add income page between them is not stepped through again.
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page).toHaveURL(/#Money$/);

  // Plan → the payback → Open the entry → Kamal; Back is the commitment again, then Plan, though Kamal's
  // page and People came before them in the browser's history.
  await main.getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: /Kamal/ }).click();
  await expect(page.getByRole("heading", { name: "Change commitment" })).toBeVisible();
  await page.getByRole("link", { name: "Open the entry" }).click();
  await expect(page.getByRole("heading", { name: "Kamal" })).toBeVisible();
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByRole("heading", { name: "Change commitment" })).toBeVisible();

  // A reload keeps the way back.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Change commitment" })).toBeVisible();
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page).toHaveURL(/#Plan$/);

  // Kamal's page opened in a new tab: Back goes to its usual parent, People.
  const tab = await page.context().newPage();
  await tab.goto(kamal);
  await expect(tab.getByRole("heading", { name: "Kamal" })).toBeVisible();
  await tab.getByRole("link", { name: "← Back" }).click();
  await expect(tab.getByRole("heading", { name: "People" })).toBeVisible();
});
