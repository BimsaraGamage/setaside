import { expect, test } from "@playwright/test";
import { signInToToday } from "./helpers";

// Journey: every pot's spends, when and what, in one place (W16). Names are unique per run,
// because a local run shares one demo user between the two browsers.

test("see each pot's spends, with when and what, on one page", async ({ page }) => {
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const name = `Fuel ${tag}`;
  const main = page.getByRole("navigation", { name: "Main" });
  await signInToToday(page);

  await main.getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: "+ New pot" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Amount this cycle (LKR)").fill("5000");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText(`${name} pot saved`);

  // A Rs 1,200 spend from the pot, with a note.
  await main.getByRole("link", { name: "Today" }).click();
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await sheet.getByRole("button", { name, exact: true }).click();
  for (const d of "1200") await sheet.getByRole("button", { name: d, exact: true }).click();
  const note = `Petrol ${tag}`;
  await sheet.getByLabel("Note").fill(note);
  await sheet.getByRole("button", { name: /^Save/ }).first().click();
  await expect(page.getByRole("dialog", { name: "Add a spend" })).toHaveCount(0);

  // Plan → All pot spends: the pot, what is left, and the spend with its day.
  await main.getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: /All pot spends/ }).click();
  await expect(page.getByRole("link", { name: "By pot" })).toHaveAttribute("aria-pressed", "true");
  const pot = page.getByRole("region", { name: `${name} pot` });
  await expect(pot).toContainText("Rs 3,800 left of Rs 5,000");
  const spend = pot.getByRole("button", { name: new RegExp(note) });
  await expect(spend).toContainText("Rs 1,200");
  await expect(spend).toContainText("Today");

  // The pot's envelope opens the pot, and Back comes back here.
  await pot.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await page.getByRole("link", { name: /Back/ }).click();

  // By day still lists it; Back goes to Plan, where it was opened from.
  await page.getByRole("link", { name: "By day" }).click();
  await expect(page.getByRole("button", { name: new RegExp(note) })).toContainText(`${name} pot`);
  await page.getByRole("link", { name: "By pot" }).click();
  await page.getByRole("link", { name: /Back/ }).click();
  await expect(page.getByRole("heading", { name: "Plan" })).toBeVisible();
});
