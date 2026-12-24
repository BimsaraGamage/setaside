import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Next cycle preview (spec 6): an Every cycle bill shows on Plan's Next cycle card.
// A fresh demo user, so the card holds only this run's rows.

test("an Every cycle bill shows in Plan's Next cycle card", async ({ page }) => {
  await signInFreshToToday(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Plan" }).click();
  const card = page.getByTestId("next-cycle");
  await expect(card).toContainText("Nothing to set aside yet.");
  await expect(card).toContainText("No salary yet to compare with.");

  await page.getByRole("link", { name: "+ Add" }).click();
  await page.getByLabel("Name").fill("Rent");
  await page.getByLabel("Amount (LKR)").fill("36,000");
  await page.getByRole("checkbox", { name: /Every cycle/ }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Plan" })).toBeVisible();

  await expect(page.getByTestId("next-cycle-bills")).toContainText("Rs 36,000");
  await expect(page.getByTestId("next-cycle-total")).toHaveText("Rs 36,000");
  await page.getByTestId("next-cycle-bills").getByText("Bills").click();
  await expect(page.getByTestId("next-cycle-bills")).toContainText("Rent");
  await page.reload();
  await page.getByTestId("next-cycle-bills").getByText("Bills").click();
  await card.screenshot({ path: "test-results/next-cycle-card.png" });
});

// A goal's share too big for the salary (SAB-153): Next cycle says the date that fits; one tap opens the goal
// with it filled in; nothing changes until Save changes.
test("a goal that makes the next cycle over: the date that fits, filled in, saved only by him", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const tabs = page.getByRole("navigation", { name: "Main" });
  const verdict = page.getByTestId("next-cycle-verdict");
  const fits = page.getByTestId("goal-fits");

  await page.goto("/#Goal");
  await page.getByLabel("What for").fill("Trip");
  await page.getByLabel("Target (LKR)").fill("900000");
  await page.getByLabel("Set aside now (LKR)").fill("0");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Trip goal saved");
  await page.getByRole("link", { name: "← Back" }).click();

  // No salary yet: nothing to compare with, so nothing to suggest.
  await tabs.getByRole("link", { name: "Plan" }).click();
  await expect(page.getByTestId("next-cycle")).toContainText("No salary yet to compare with.");
  await expect(fits).toHaveCount(0);

  await salaryArrives(page, "100000");
  await page.reload();
  await tabs.getByRole("link", { name: "Plan" }).click();
  await expect(verdict).toContainText("Over by");
  await expect(fits).toContainText("A later date would fit:");
  await page.getByTestId("next-cycle").screenshot({ path: "test-results/goal-fits-card.png" });

  // Opened and left unsaved: nothing changed.
  const suggestion = fits.getByRole("link", { name: /^Trip by/ });
  await suggestion.click();
  await expect(page.getByTestId("goal-fit-note")).toContainText("Nothing changes until you save.");
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toBeEnabled();
  await page.screenshot({ path: "test-results/goal-fits-goal.png" });
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(verdict).toContainText("Over by");

  await suggestion.click();
  await save.click();
  await expect(page.getByTestId("goal-fit-note")).toHaveCount(0);
  await expect(save).toBeDisabled();
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(verdict).toHaveText("Within budget");
  await expect(fits).toHaveCount(0);
});

/** A salary day with only the salary: everything else as it is filled in. */
async function salaryArrives(page: Page, amount: string) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();
  await page.getByRole("link", { name: "Salary arrived" }).click();
  await page.getByLabel("Salary (LKR)").fill(amount);
  while (!(await page.getByRole("button", { name: "Start new cycle" }).isVisible())) {
    await page.getByRole("button", { name: "Next" }).click();
  }
  await page.getByRole("button", { name: "Start new cycle" }).click();
  await expect(page.getByRole("status")).toContainText("New cycle started");
}
