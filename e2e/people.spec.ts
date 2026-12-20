import { expect, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: people (backlog item 20, spec 9 and 16). A demo user of its own, so
// free money starts at Rs 90,000.

test("lend, get some back, borrow with a payback, then settle", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await expect(page.getByTestId("free-money")).toHaveText("Rs 90,000");

  // I lent money: Rs 10,000 to Nimal comes out of free money now.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: "I lent money" }).click();
  await page.getByLabel("To whom").fill("Nimal");
  await page.getByLabel("Amount (LKR)").fill("10000");
  await page.getByRole("button", { name: "Lend" }).click();
  await expect(page.getByRole("status")).toContainText("Lent Rs 10,000 to Nimal");
  await expect(page.getByTestId("person-owed-Nimal")).toContainText("Owes you Rs 10,000");

  // Got it back: Rs 4,000, Rs 1,000 of it to savings.
  await page.getByRole("link", { name: /Nimal/ }).click();
  await page.getByRole("link", { name: "Got it back" }).click();
  await expect(page.getByLabel("Amount (LKR)")).toHaveValue("10000");
  await page.getByLabel("Amount (LKR)").fill("4000");
  await page.getByLabel("To savings (LKR)").fill("1000");
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(page.getByRole("status")).toContainText("Got Rs 4,000 back from Nimal");
  await expect(page.getByTestId("person-owed-Nimal")).toContainText("Owes you Rs 6,000");

  // I borrowed Rs 20,000 from Kamal (Add income, kind Borrowed), no payback date yet.
  await page.getByRole("link", { name: "I borrowed" }).click();
  await expect(page.getByRole("radio", { name: "Borrowed" })).toBeChecked();
  await page.getByLabel("From whom").fill("Kamal");
  await page.getByLabel("Amount (LKR)").fill("20000");
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(page.getByRole("status")).toContainText("Borrowed Rs 20,000 from Kamal");
  await expect(page.getByTestId("person-owed-Kamal")).toContainText("You owe Rs 20,000");

  // Free money: 90,000 − 10,000 lent + 3,000 back (1,000 saved) + 20,000 borrowed.
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 103,000");

  // A payback from Kamal's page, due today: set aside, shown on Next up.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: /Kamal/ }).click();
  await expect(page.getByLabel("Pay back (LKR)")).toHaveValue("20000");
  await page.getByRole("button", { name: "Add a payback" }).click();
  await expect(page.getByRole("status")).toContainText("Payback to Kamal set aside");
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 83,000");
  const nextUp = page.getByRole("region", { name: "Next up · already set aside" });
  await expect(nextUp).toContainText("Borrowed from Kamal");

  // Settled: the payback is finished, its money free again; Kamal moves to Settled.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: /Kamal/ }).click();
  await page.getByRole("button", { name: "Settled" }).click();
  await expect(page.getByRole("status")).toContainText("Kamal settled");
  await expect(page.getByTestId("person-owed")).toContainText("Settled");
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByRole("region", { name: "Settled" })).toContainText("Kamal");
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 103,000");
});

// SAB-122: a lent entry saved as Rs 300 and paid back in full was really Rs 3,000.
test("fix a lent amount after it was paid back in full", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: "I lent money" }).click();
  await page.getByLabel("To whom").fill("Nimal");
  await page.getByLabel("Amount (LKR)").fill("300");
  await page.getByRole("button", { name: "Lend" }).click();
  await page.getByRole("link", { name: /Nimal/ }).click();
  await page.getByRole("link", { name: "Got it back" }).click();
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(page.getByTestId("person-owed-Nimal")).toContainText("Paid back");

  // Edit: Rs 300 → Rs 3,000; the rest is owed again, free money falls by the difference.
  await page.getByRole("link", { name: /Nimal/ }).click();
  await expect(page.getByTestId("person-owed")).toHaveText("Paid back in full");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Amount (LKR)")).toHaveValue("300");
  await page.getByLabel("Amount (LKR)").fill("299");
  await expect(page.getByRole("button", { name: "Save change" })).toBeDisabled();
  await page.getByLabel("Amount (LKR)").fill("3000");
  await page.getByRole("button", { name: "Save change" }).click();
  await expect(page.getByRole("status")).toContainText("Nimal changed");
  await expect(page.getByTestId("person-owed")).toHaveText("Owes you Rs 2,700");
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 87,300");

  // A Got it back row is deleted from the entry's page; its Undo puts it back.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: /Nimal/ }).click();
  await page.getByTestId("got-back").click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByTestId("person-owed")).toHaveText("Owes you Rs 3,000");
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("person-owed")).toHaveText("Owes you Rs 2,700");

  // Or Edit it in place, same day: Rs 300 back becomes Rs 3,000, paid back in full again.
  await page.getByTestId("got-back").click();
  await page.getByRole("button", { name: "Edit got back" }).click();
  await page.getByLabel("Amount (LKR)").fill("3001");
  await expect(page.getByRole("button", { name: "Save change" })).toBeDisabled();
  await page.getByLabel("Amount (LKR)").fill("3000");
  await page.getByRole("button", { name: "Save change" }).click();
  await expect(page.getByRole("status")).toContainText("Got back from Nimal changed");
  await expect(page.getByTestId("person-owed")).toHaveText("Paid back in full");
});

// Feedback 01a1ff2f: on a narrow phone the Add income kinds stay inside the card.
test("add income kinds wrap inside the card on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 473, height: 900 });
  await signInFreshToToday(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: "I borrowed" }).click();
  const kinds = page.getByRole("group", { name: "Kind" });
  const cardBox = await page.locator("section.card").filter({ has: kinds }).boundingBox();
  if (!cardBox) throw new Error("no card");
  const right = cardBox.x + cardBox.width;
  for (const target of [
    kinds,
    kinds.locator("label", { hasText: "Extra income" }),
    kinds.locator("label", { hasText: "Paid back to me" }),
    page.getByLabel("From whom"),
  ]) {
    const box = await target.boundingBox();
    expect(box ? box.x + box.width : Number.POSITIVE_INFINITY).toBeLessThanOrEqual(right);
  }
  const pageWidth = await page.locator("html").evaluate((el) => el.scrollWidth);
  expect(pageWidth).toBeLessThanOrEqual(473);
  await page.screenshot({ path: "test-results/add-income-phone.png", fullPage: true });
});
