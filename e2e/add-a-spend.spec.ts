import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday, signInToToday } from "./helpers";

// Journey: add a spend (spec 16, backlog item 4). Notes are unique per run,
// because a local run shares one demo user between the two browsers.

async function typeAmount(page: Page, digits: string) {
  const sheet = page.getByRole("dialog");
  for (const d of digits) await sheet.getByRole("button", { name: d, exact: true }).click();
}

test("add a spend, undo it, add it again, change it on Money › Spends, delete it", async ({ page }) => {
  const note = `Tea ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await signInToToday(page);
  const card = page.getByRole("region", { name: "Today's spends" });
  const row = (amount: string) => page.getByRole("button", { name: `${note} ${amount}` });

  // The spend sheet: number pad, live "left today" line, note, Save.
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByLabel("Date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  // Time of day (SAB-109): starts on the clock, changeable.
  await expect(sheet.getByLabel("Time")).toHaveValue(/^\d{2}:\d{2}$/);

  // No amount yet (SAB-84): Save is off and a line says how to save; Finish later or an amount clears it.
  const hint = sheet.getByTestId("save-hint");
  await sheet.getByLabel("Note").fill(note);
  await expect(sheet.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(hint).toHaveText("Enter an amount, or tick Finish later to add it later");
  await sheet.getByLabel("Finish later").check();
  await expect(hint).toBeHidden();
  await sheet.getByLabel("Finish later").uncheck();
  await expect(hint).toBeVisible();

  await typeAmount(page, "1234");
  await expect(hint).toBeHidden();
  await expect(sheet.getByTestId("sheet-amount")).toHaveText("Rs 1,234");
  await expect(sheet.getByTestId("sheet-left")).toHaveText(/(left today after this|Over today by)/);
  await sheet.getByLabel("Note").fill(note);
  await sheet.getByRole("button", { name: "Save" }).click();

  // Saved: toast with Undo; the spend shows under today's card.
  await expect(page.getByRole("status")).toContainText("Spend saved");
  await expect(card.getByRole("button", { name: `${note} Rs 1,234` })).toBeVisible();
  await expect(page.getByTestId("spent-today")).toHaveText(/left today Spent Rs [\d,]+$/);

  // Undo takes it away again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row("Rs 1,234")).toHaveCount(0);

  // Add it again, then change it from Money › Spends.
  await page.getByRole("button", { name: "Add a spend" }).click();
  await typeAmount(page, "1234");
  await sheet.getByLabel("Note").fill(note);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(row("Rs 1,234")).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Spends/ }).click();
  await expect(page.getByRole("heading", { name: "Spends" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeHidden();
  await row("Rs 1,234").click();
  const change = page.getByRole("dialog", { name: "Change spend" });
  await change.getByRole("button", { name: "Delete digit" }).click();
  await change.getByRole("button", { name: "5", exact: true }).click();
  await expect(change.getByTestId("sheet-amount")).toHaveText("Rs 1,235");
  await change.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Spend changed");
  await expect(row("Rs 1,235")).toBeVisible();

  // Its time shows small under the amount; changed on the sheet, the list follows (SAB-109).
  await expect(row("Rs 1,235")).toContainText(/Rs 1,235\d{2}:\d{2}$/);
  await row("Rs 1,235").click();
  await change.getByLabel("Time").fill("07:45");
  await change.getByRole("button", { name: "Save" }).click();
  await expect(row("Rs 1,235")).toContainText("07:45");

  // Delete it.
  await row("Rs 1,235").click();
  await change.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Spend deleted");
  await expect(row("Rs 1,235")).toHaveCount(0);

  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByRole("heading", { name: "Money" })).toBeVisible();
});

// SAB-124: on a phone the Add a spend sheet fits the screen; the header wraps so Close stays in view.
for (const width of [320, 411]) {
  test(`the Add a spend sheet fits a ${width} px phone with no sideways scroll`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signInFreshToToday(page);
    // A place with a long name, as in real use: its Paid from select is as wide as its longest name.
    const place = {
      id: crypto.randomUUID(),
      name: "Commercial Bank salary account (main)",
      balance: { id: crypto.randomUUID(), amountMinor: 2_000_000 },
    };
    expect((await page.request.post("/api/places", { data: place })).ok()).toBe(true);
    await page.reload();
    await page.getByRole("button", { name: "Add a spend" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a spend" });
    await expect(sheet).toBeVisible();
    const { scroll, client } = await sheet.evaluate((el) => ({
      scroll: el.scrollWidth,
      client: el.clientWidth,
    }));
    expect(scroll).toBeLessThanOrEqual(client);
    const pageWidth = await page.locator("html").evaluate((el) => el.scrollWidth);
    expect(pageWidth).toBeLessThanOrEqual(width);
    for (const target of [
      sheet.getByRole("button", { name: "Close" }),
      sheet.getByLabel("Note"),
      sheet.getByRole("button", { name: "Delete digit" }),
      sheet.getByRole("button", { name: "Save" }),
    ]) {
      const box = await target.boundingBox();
      expect(box ? box.x + box.width : Number.POSITIVE_INFINITY).toBeLessThanOrEqual(width);
    }
    await page.screenshot({ path: `test-results/add-a-spend-${width}.png` });
  });
}

// SAB-162: however many pots there are and however long a name, the number pad and Save are on the screen at
// once on the smallest phone, and the sheet is never wider than it.
test("many pots leave the number pad and Save on a small screen", async ({ page }) => {
  await signInFreshToToday(page);
  const pots = ["Donaudampfschifffahrtsgesellschaftskasse", ..."abcdefghijkl"].map((n) => `${n} pot`);
  for (const name of pots) {
    const res = await page.request.post("/api/pots", {
      data: {
        id: crypto.randomUUID(),
        allocationId: crypto.randomUUID(),
        name,
        usualAmountMinor: 100_00,
        amountMinor: 100_00,
      },
    });
    expect(res.ok()).toBe(true);
  }
  await page.reload();
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  const inScreen = async () => {
    for (const name of ["1", "Delete digit", "Save", "Close"]) {
      await expect(sheet.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    for (const part of [sheet, sheet.locator(".spend-top")]) {
      expect(await part.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    }
  };
  await inScreen();
  const key = sheet.getByRole("button", { name: "5", exact: true });
  const top = (await key.boundingBox())?.y;
  // The last pot is reached by sliding the line of pots; the pad stays where it was.
  const last = sheet.getByRole("group", { name: "Spend from" }).getByRole("button").last();
  await last.click();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await key.click();
  expect((await key.boundingBox())?.y).toBe(top);
  await expect(sheet.getByTestId("sheet-left")).toContainText("Rs 95 left in it");
});

// SAB-162: the message about the last spend floats low on the screen, where the number pad now is. It waits
// behind the sheet, so a second spend can be typed at once, and its Undo is there again when the sheet closes.
test("the last message never covers the number pad", async ({ page }) => {
  await signInFreshToToday(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await page.getByRole("button", { name: "Add a spend" }).click();
  await sheet.getByRole("button", { name: "5", exact: true }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Spend saved");
  await page.getByRole("button", { name: "Add a spend" }).click();
  // Well inside the 6 seconds the message stays.
  for (const name of ["7", "0", "Delete digit"]) {
    await sheet.getByRole("button", { name, exact: true }).click({ timeout: 1000 });
  }
  await sheet.getByRole("button", { name: "Close" }).click({ timeout: 1000 });
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click({ timeout: 2000 });
  await expect(page.getByRole("status")).toHaveCount(0);
});
