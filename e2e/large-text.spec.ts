import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: everything stays readable at 200% text on the narrowest phone (SAB-216). Made-up shops and amounts only.

const tabs = ["Today", "Plan", "Money", "Past", "Settings"];
const main = (page: Page) => page.getByRole("navigation", { name: "Main" });

const textSize = (page: Page, percent: number) =>
  page.evaluate((p) => {
    document.documentElement.style.fontSize = `${p}%`;
  }, percent);

/** Each tab's word as drawn, against its own place in the bar and the screen's edges. */
const labels = (page: Page) =>
  main(page)
    .getByRole("link")
    .evaluateAll((links) =>
      links.map((a) => {
        const range = document.createRange();
        range.selectNodeContents(a.lastChild as Node);
        const word = range.getBoundingClientRect();
        const own = a.getBoundingClientRect();
        return {
          name: a.textContent,
          left: word.left - Math.max(own.left, 0),
          right: Math.min(own.right, innerWidth) - word.right,
          size: Number.parseFloat(getComputedStyle(a).fontSize),
        };
      }),
    );

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function shot(page: Page, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
}

test("the tab bar's five labels are whole at 200% text on a 320 px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signInFreshToToday(page);
  await page.evaluate(() => document.fonts.ready);

  // Normal text: the size the bar always had.
  for (const l of await labels(page)) expect(l.size, `${l.name}`).toBeCloseTo(0.78 * 16, 1);
  await shot(page, "tabs-100");

  await textSize(page, 200);
  for (const tab of tabs) {
    await main(page).getByRole("link", { name: tab }).click();
    // The open tab is drawn bolder, so wider: each one is measured as the open one.
    await expect(main(page).getByRole("link", { name: tab })).toHaveAttribute("aria-current", "page");
    const drawn = await labels(page);
    expect(drawn.map((l) => l.name)).toEqual(tabs);
    for (const l of drawn) {
      expect(l.left, `${l.name}, left, on ${tab}`).toBeGreaterThanOrEqual(0);
      expect(l.right, `${l.name}, right, on ${tab}`).toBeGreaterThanOrEqual(0);
      // Large text still makes them larger.
      expect(l.size, `${l.name}, size`).toBeGreaterThan(0.78 * 16);
    }
    expect(await sideways(page), `sideways scroll on ${tab}`).toBe(0);
    await shot(page, `tabs-200-${tab}`);
  }
});

test('"Bank says" is whole at 200% text on a 320 px phone: Today, Money, the card\'s page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signInFreshToToday(page);
  await main(page).getByRole("link", { name: "Money" }).click();
  await page
    .getByRole("link", { name: /^\+ Add a/ })
    .filter({ hasText: "card" })
    .click();
  await page.getByLabel("Name").fill("Visa");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Visa added");
  await page
    .getByRole("link", { name: "← Back" })
    .or(main(page).getByRole("link", { name: "Today" }))
    .first()
    .click();
  await main(page).getByRole("link", { name: "Today" }).click();
  await page.getByTestId("today-card").getByRole("button", { name: "Set the limit" }).click();
  const limit = page.getByRole("dialog", { name: "Card limit" });
  await limit.getByLabel("Limit (LKR)").fill("200000");
  await limit.getByRole("button", { name: "Save" }).click();
  await expect(limit).toBeHidden();
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo" }).format(new Date());
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  await tell
    .getByLabel("What happened")
    .fill(
      `Dear Cardholder, Purchase at TEA HUT COLOMBO LK for LKR 500.00 on ${day} 12:03 AM has been authorised on your credit card #4321 Card AVL BAL 196,300.00`,
    );
  await tell.getByRole("button", { name: "Read it" }).click();
  await tell.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tell).toBeHidden();
  await textSize(page, 200);

  // What was saved, with its Undo inside the note.
  const note = page.getByRole("status");
  const undo = await note.getByRole("button", { name: "Undo" }).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return (el.parentElement as Element).getBoundingClientRect().right - range.getBoundingClientRect().right;
  });
  expect(undo, "Undo inside its note").toBeGreaterThan(0);
  await shot(page, "note");
  await expect(note).toHaveCount(0, { timeout: 15_000 });

  const whole = async (id: string, name: string) => {
    const words = page.getByTestId(id);
    await expect(words).toContainText("Bank says Rs 3,200 less");
    await words.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const cut = await words.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      const bar = document.querySelector(".tabs:not([hidden])")?.getBoundingClientRect().top ?? innerHeight;
      // Every box around the words that hides what goes past it.
      const boxes = [];
      for (let b: Element | null = el; b && b !== document.body; b = b.parentElement)
        if (getComputedStyle(b).overflow !== "visible") boxes.push(b.getBoundingClientRect());
      return {
        sides: r.left < 0 || r.right > innerWidth,
        ends: r.top < 0 || r.bottom > bar,
        box: boxes.some((b) => r.left < b.left || r.right > b.right || r.top < b.top || r.bottom > b.bottom),
      };
    });
    expect(cut, name).toEqual({ sides: false, ends: false, box: false });
    expect(await sideways(page), `sideways scroll, ${name}`).toBe(0);
    await shot(page, `bank-${name}`);
  };
  await whole("card-bank-Visa", "today");
  await main(page).getByRole("link", { name: "Money" }).click();
  await expect(page.getByTestId("card-balance-Visa")).toBeVisible();
  await whole("card-bank-Visa", "money");
  await main(page).getByRole("link", { name: "Today" }).click();
  await page.getByTestId("today-card").getByRole("link", { name: /Visa/ }).click();
  await whole("bank-check", "card");
});
