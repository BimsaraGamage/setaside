/// <reference lib="dom" />
import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// The message after a change floats over the page: it never lies on something to tap (SAB-165, spec 10).

/** What can be tapped and lies under the message now. */
const underTheMessage = (page: Page) =>
  page.evaluate(() => {
    const toast = document.querySelector(".toast");
    if (!toast) return ["no message"];
    const at = toast.getBoundingClientRect();
    if (at.top < 0 || at.bottom > window.innerHeight) return ["the message is off the screen"];
    return [...document.querySelectorAll("a[href], button, input, select, textarea, summary, label")]
      .filter((el) => !toast.contains(el))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.bottom > at.top && r.top < at.bottom;
      })
      .map((el) => el.textContent);
  });

for (const size of [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
]) {
  test(`the message after a change leaves every button free, ${size.width} wide`, async ({ page }) => {
    await page.setViewportSize(size);
    await signInFreshToToday(page);
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Money" }).click();
    await page.getByRole("link", { name: /^Add income/ }).click();
    await page.getByLabel("Amount (LKR)").fill("5000");
    await page.getByRole("button", { name: "Add income" }).click();
    await expect(page.getByRole("status")).toContainText("Income added");
    await expect.poll(() => underTheMessage(page)).toEqual([]);

    // Scrolled to the buttons at the bottom: it moves out of their way, and Undo still works.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => underTheMessage(page)).toEqual([]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("link", { name: /^Income/ })).toContainText("1 this cycle");
  });
}
