import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: free money at exactly zero is used up, never "over by -Rs 0" (SAB-172, spec 7, 12).

test("free money at exactly zero: Used up on the chip and in the reminder; Over by only below zero", async ({
  page,
}) => {
  test.slow();
  await signInFreshToToday(page);
  const verdict = page.getByRole("region", { name: "You can spend today" }).getByTestId("verdict");
  const reminders = page.getByRole("region", { name: "Reminders" });

  // Exactly what is held (Rs 90,000).
  await addSpend(page, "90000");
  await expect(verdict).toHaveText("Used up");
  await expect(verdict).not.toHaveClass(/bad/);
  await expect(reminders.getByText("Free money: used up", { exact: true })).toBeVisible();
  await expect(page.getByText(/-\s?Rs 0/)).toHaveCount(0);

  for (const width of [320, 390]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme });
      await expect(verdict).toBeVisible();
      expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(width);
      await page.screenshot({ path: test.info().outputPath(`zero-${width}-${colorScheme}.png`) });
    }
  }

  // One rupee more is over, in red.
  await addSpend(page, "1");
  await expect(verdict).toHaveText("Over by Rs 1");
  await expect(verdict).toHaveClass(/bad/);
  await expect(reminders.getByText("Free money: over by Rs 1", { exact: true })).toBeVisible();
});

async function addSpend(page: Page, digits: string) {
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  for (const d of digits) await sheet.getByRole("button", { name: d, exact: true }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
}
