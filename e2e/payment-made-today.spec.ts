import { expect, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: a bill payment made today is easy to find (SAB-171). It shows on Today and in
// Money > Spends, with a sum of its own; "Spent" and what is left today never move.

test("pay part of a bill, find it on Today and in Spends, change it, finish the bill, delete it", async ({
  page,
}) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  const spent = page.getByTestId("spent-today");
  const paid = page.getByTestId("paid-today");
  const rows = page.getByTestId("paid-row");
  await expect(spent).toHaveText(/left today Spent Rs 0$/);
  await expect(paid).toHaveCount(0);

  await main.getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: "+ Add" }).click();
  await page.getByLabel("Name").fill("Water bill");
  await page.getByLabel("Amount (LKR)").fill("300");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Commitment saved");
  await main.getByRole("link", { name: "Today" }).click();
  // Setting the bill aside moves today's numbers; paying it must not.
  const before = await spent.innerText();

  // Inner pages have no tab bar: back out of them first.
  const toToday = async () => {
    const back = page.getByRole("link", { name: /Back$/ });
    const tab = main.getByRole("link", { name: "Today" });
    await expect(async () => {
      if (!(await tab.isVisible())) await back.click({ timeout: 1000 });
      await tab.click({ timeout: 1000 });
    }).toPass();
  };

  const payFromNextUp = async (amount?: string) => {
    await page
      .getByRole("region", { name: "Next up · already set aside" })
      .getByRole("link", { name: /Water bill/ })
      .click();
    await page.getByRole("link", { name: "Pay", exact: true }).click();
    if (amount) await page.getByLabel("Amount paid (LKR)").fill(amount);
    await page.getByRole("button", { name: "Pay", exact: true }).click();
    await expect(page.getByTestId("still-to-pay")).toContainText("Paid Rs");
    await toToday();
  };

  // Part of it, with no connection: it shows at once, marked not sent.
  await page.context().setOffline(true);
  await payFromNextUp("100");
  await expect(paid).toContainText("Rs 100");
  // A card of its own, with its own sum; no spends card on a day without a spend.
  await expect(page.getByRole("region", { name: "Bills paid today" }).getByTestId("paid-row")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Today's spends" })).toHaveCount(0);
  await expect(rows).toHaveText(/Water bill\s*Not sent · Bill · part paid\s*Rs 100/);
  await page.context().setOffline(false);
  await expect(rows).toHaveText(/Water bill\s*Bill · part paid\s*Rs 100/);
  expect(await spent.innerText()).toBe(before);

  // The same payment in Money > Spends; the day's spent total has none of it.
  await main.getByRole("link", { name: "Money" }).click();
  const spends = page.getByRole("link", { name: /^Spends/ });
  await expect(spends).toContainText("0 this cycle");
  await expect(spends).toContainText("1 bill payment");
  await spends.click();
  await expect(rows).toHaveText(/Water bill\s*Bill · part paid\s*Rs 100/);
  await expect(page.locator(".day-head")).toContainText("Rs 0");
  await expect(page.locator(".paid-head")).toHaveText(/Bills paid\s*Rs 100/);

  // Tapping it opens the payment; the new amount shows everywhere.
  await rows.click();
  await page.getByLabel("Amount paid (LKR)").fill("120");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("still-to-pay")).toContainText("Paid Rs 120");
  await toToday();
  await expect(paid).toContainText("Rs 120");

  // The rest: the finished bill leaves Next up, and both payments stay to be found.
  await payFromNextUp();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Bill · paid");
  await expect(paid).toContainText("Rs 300");
  expect(await spent.innerText()).toBe(before);

  // Deleted, it is gone from here; Undo brings it back.
  await rows.filter({ hasText: "Rs 120" }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("status")).toContainText("deleted");
  await toToday();
  await expect(rows).toHaveCount(1);
  await expect(paid).toContainText("Rs 180");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(2);
  await expect(paid).toContainText("Rs 300");
});
