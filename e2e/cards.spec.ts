import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: cards and card balance (backlog item 18, spec 9 and 16). A demo user of
// its own, so free money starts at Rs 90,000.

async function typeAmount(page: Page, digits: string) {
  const sheet = page.getByRole("dialog");
  for (const d of digits) await sheet.getByRole("button", { name: d, exact: true }).click();
}

test("add a card, spend on it, add its bill and pay part of it", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await expect(page.getByTestId("free-money")).toHaveText("Rs 90,000");

  // A new card from Money.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: "+ Add a card" }).click();
  await page.getByLabel("Name").fill("Visa");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Visa added");
  await expect(page.getByTestId("card-balance-Visa")).toContainText("Rs 0");

  // A Rs 500 card spend lowers free money at once, like cash.
  await main.getByRole("link", { name: "Today" }).click();
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await typeAmount(page, "500");
  await sheet.getByLabel("Card").check();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Spend saved");
  await expect(page.getByTestId("free-money")).toHaveText("Rs 89,500");

  // The card page: the balance, and the bill filled from it.
  await main.getByRole("link", { name: "Money" }).click();
  await expect(main.getByRole("link", { name: "Money" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: /Visa/ }).click();
  await expect(page.getByTestId("card-balance")).toHaveText("Rs 500");
  // Its spends show the day and time, to match a card alert (SAB-109).
  await expect(page.getByRole("region", { name: "Card spends this cycle" })).toContainText(
    /Rs 500Today \d{2}:\d{2}/,
  );
  await expect(page.getByLabel("Amount (LKR)")).toHaveValue("500");
  // Every cycle says what salary day really does (SAB-107): filled from the card, on its day.
  const fromCard =
    /filled from the card balance less what its open bills still owe, on the \d+(st|nd|rd|th) of each month/;
  await expect(page.locator("label", { hasText: "Every cycle" })).toContainText(fromCard);
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/card-page.png`, fullPage: true });
  await page.getByRole("button", { name: "Add the bill" }).click();
  await expect(page.getByRole("status")).toContainText("Commitment saved");

  // Pay Rs 200 of it: free money stays the same, Rs 300 stays owed.
  await page.getByRole("link", { name: "Pay the bill" }).click();
  await expect(page.getByTestId("pay-held")).toBeVisible();
  await page.getByLabel("Amount paid (LKR)").fill("200");
  await expect(page.getByLabel("This finishes it")).not.toBeChecked();
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Payment saved");
  await expect(page.getByTestId("card-bill-note")).toContainText("balance Rs 300");
  // Every cycle fills the next bill from the card balance, not this amount (SAB-107).
  await expect(page.getByTestId("every-cycle-hint")).toContainText("filled from the card balance");

  // Back goes the way it came (SAB-97): the card page, then Money.
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("card-balance")).toBeVisible();
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 89,500");
  const nextUp = page.getByRole("region", { name: "Next up · already set aside" });
  await expect(nextUp).toContainText("Visa balance Rs 300");
  // Held money is not set aside again.
  await expect(page.getByTestId("next-up-total")).toHaveText("Rs 0");
  // The bill's page, opened from Next up as Bimsara did (SAB-107).
  await nextUp.getByRole("link", { name: /Visa/ }).first().click();
  await expect(page.locator("label", { hasText: "Every cycle" })).toContainText(fromCard);
  await expect(page.locator("label", { hasText: "Every cycle" })).not.toContainText("with this amount");
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/bill-page.png`, fullPage: true });

  // Plan › Every cycle shows the card bill as filled from the card, not a fixed amount.
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: "Every cycle" }).click();
  await expect(page.getByRole("region", { name: "Usual commitments" })).toContainText(
    "From the card balance on the",
  );
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/every-cycle.png`, fullPage: true });
});

// SAB-106 (GitHub #170): a changed bill on the card page is kept when the page is left, and says it is not
// added yet, so a due date typed but never added is never lost without a word.
test("a card bill typed but not added is kept and says so", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);

  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: "+ Add a card" }).click();
  await page.getByLabel("Name").fill("Amex");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Amex added");

  await main.getByRole("link", { name: "Today" }).click();
  await page.getByRole("button", { name: "Add a spend" }).click();
  await typeAmount(page, "800");
  await page.getByRole("dialog", { name: "Add a spend" }).getByLabel("Card").check();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Spend saved");

  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Amex/ }).click();
  await expect(page.getByTestId("no-card-bill")).toContainText("No bill yet");
  await expect(page.getByTestId("card-bill-not-added")).toHaveCount(0);

  // Change the amount and Every cycle, then leave without adding.
  await page.getByLabel("Amount (LKR)").fill("750");
  await page.getByLabel(/Every cycle/).uncheck();
  await expect(page.getByTestId("card-bill-not-added")).toContainText("Not added yet");
  await page.screenshot({ path: "test-results/card-bill-not-added.png", fullPage: true });
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();

  // Back on the card page: both changes are still there, still not added.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Amex/ }).click();
  await expect(page.getByLabel("Amount (LKR)")).toHaveValue("750");
  await expect(page.getByLabel(/Every cycle/)).not.toBeChecked();
  await expect(page.getByTestId("card-bill-not-added")).toBeVisible();

  // Adding it clears the draft: the bill shows instead of the form.
  await page.getByRole("button", { name: "Add the bill" }).click();
  await expect(page.getByRole("status")).toContainText("Commitment saved");
  await expect(page.getByRole("link", { name: "Pay the bill" })).toBeVisible();
  await expect(page.getByTestId("no-card-bill")).toHaveCount(0);
});

// SAB-108 (GitHub #172): card spends made after the bill are shown as in no bill yet, and one tap adds them.
test("card spends after the bill show as not in a bill yet and can be added to it", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  const spendOnCard = async (digits: string) => {
    await main.getByRole("link", { name: "Today" }).click();
    await page.getByRole("button", { name: "Add a spend" }).click();
    await typeAmount(page, digits);
    const sheet = page.getByRole("dialog", { name: "Add a spend" });
    await sheet.getByLabel("Card").check();
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toContainText("Spend saved");
  };
  await signInFreshToToday(page);

  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: "+ Add a card" }).click();
  await page.getByLabel("Name").fill("Mastercard");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Mastercard added");

  // A bill made at Rs 500, then Rs 300 more spent on the card.
  await spendOnCard("500");
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Mastercard/ }).click();
  await page.getByRole("button", { name: "Add the bill" }).click();
  await expect(page.getByRole("status")).toContainText("Commitment saved");
  await page.getByRole("link", { name: "← Back" }).click();
  await spendOnCard("300");

  // Next up says so, and the bill page adds it in one tap.
  const nextUp = page.getByRole("region", { name: "Next up · already set aside" });
  await expect(nextUp).toContainText("Rs 300 not in a bill yet");
  await nextUp.getByRole("link", { name: /Mastercard/ }).click();
  await expect(page.getByTestId("card-bill-behind")).toContainText(
    "Rs 300 spent on the card is in no bill yet",
  );
  await page.getByRole("button", { name: "Add it to this bill" }).click();
  await expect(page.getByLabel("Amount (LKR)")).toHaveValue("800");
  await expect(page.getByTestId("card-bill-behind")).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Commitment changed");
  await main.getByRole("link", { name: "Today" }).click();
  await expect(nextUp).not.toContainText("not in a bill yet");
});

// SAB-211 (GitHub #174): an optional limit shows the credit left, and moves no money number.
test("set a card's limit, go over it, undo and take it off; free money never moves", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await expect(page.getByTestId("today-card")).toHaveCount(0);

  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: "+ Add a card" }).click();
  await page.getByLabel("Name").fill("Visa");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Visa added");
  await main.getByRole("link", { name: "Today" }).click();
  await page.getByRole("button", { name: "Add a spend" }).click();
  await typeAmount(page, "500");
  const spend = page.getByRole("dialog", { name: "Add a spend" });
  await spend.getByLabel("Card").check();
  await spend.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Spend saved");
  await expect(page.getByTestId("free-money")).toHaveText("Rs 89,500");

  // From Today: the sheet says what the limit leaves before it is saved.
  const card = page.getByTestId("today-card");
  await expect(page.getByTestId("today-card-balance")).toHaveText("Rs 500");
  await card.getByRole("button", { name: "Set the limit" }).click();
  const sheet = page.getByRole("dialog", { name: "Card limit" });
  await sheet.getByLabel("Limit (LKR)").fill("0");
  await expect(sheet.getByRole("button", { name: "Save" })).toBeDisabled();
  await sheet.getByLabel("Limit (LKR)").fill("2000");
  await expect(sheet.getByTestId("limit-leaves")).toHaveText("You owe Rs 500, so Rs 1,500 is left to use.");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Visa limit Rs 2,000");
  await expect(card).toContainText("Rs 1,500 left to use");
  await expect(card.getByTestId("more-cards")).toHaveCount(0);
  await expect(page.getByTestId("free-money")).toHaveText("Rs 89,500");

  // The card opens its page; a lower limit is over, and Undo puts the old one back.
  await card.getByRole("link", { name: /Visa/ }).click();
  await expect(page.getByTestId("card-limit")).toHaveText("Rs 2,000");
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await sheet.getByLabel("Limit (LKR)").fill("400");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("card-left-Visa")).toHaveText("Over the limit by Rs 100");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("card-left-Visa")).toHaveText("Rs 1,500 left to use");

  // Empty takes it off.
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await sheet.getByLabel("Limit (LKR)").fill("");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("No limit on Visa");
  await expect(page.getByRole("button", { name: "Set the limit" })).toBeVisible();

  // A second card: one tap from Today to all of them.
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Money" }).click();
  await expect(page.getByRole("link", { name: /Visa/ })).toContainText("No limit set");
  await page.getByRole("link", { name: "+ Add another card" }).click();
  await page.getByLabel("Name").fill("Amex");
  await page.getByRole("button", { name: "Save" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(card.getByRole("link", { name: /Visa/ })).toBeVisible();
  await card.getByRole("link", { name: "+1 card" }).click();
  await expect(page.getByTestId("card-balance-Amex")).toHaveText("Rs 0");
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 89,500");
});

// His problem was not finding the figure: it must not slide down as the day's spends grow.
test("the card is on Today's first screen with four spends today", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: "+ Add a card" }).click();
  await page.getByLabel("Name").fill("Visa");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Visa added");
  await main.getByRole("link", { name: "Today" }).click();
  const spends = page.getByRole("region", { name: "Today's spends" });
  for (const [i, amount] of ["500", "120", "340", "75"].entries()) {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await typeAmount(page, amount);
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Save" }).click();
    await expect(spends.getByRole("button")).toHaveCount(i + 1);
  }
  await page.reload();
  await expect(spends.getByRole("button")).toHaveCount(4);

  // All of it, down to the line with what is left, is above the tabs without scrolling.
  expect(await page.evaluate("window.scrollY")).toBe(0);
  const card = await page.getByTestId("today-card").boundingBox();
  const tabs = await main.boundingBox();
  const first = await spends.boundingBox();
  if (!card || !tabs || !first) throw new Error("not drawn");
  expect(card.y + card.height).toBeLessThanOrEqual(tabs.y);
  expect(card.y + card.height).toBeLessThanOrEqual(first.y);
});
