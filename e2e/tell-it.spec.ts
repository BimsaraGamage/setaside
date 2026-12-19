import { expect, test } from "@playwright/test";
import { signInToToday } from "./helpers";

// Journey: Tell it (SAB-120/121). A sentence in plain words becomes a card to confirm;
// Save saves it like the spend sheet, Change opens the sheet filled in, and what it
// can't do says where to go. Notes are unique per run (one demo user, two browsers).

test("tell it in plain words: one line, two lines, change, and what it can't do", async ({ page }) => {
  // Letters only: a second number in a line makes it one the rules leave to the backup reader.
  const tag = Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    "",
  );
  await signInToToday(page);

  // From the + sheet.
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const box = tell.getByLabel("What happened");

  // One spend: a card, then Save.
  await box.fill(`tea ${tag} 120`);
  await tell.getByRole("button", { name: "Read it" }).click();
  const card = tell.getByLabel("Spend · Free money");
  await expect(card).toContainText("Rs 120");
  await expect(card).toContainText("Today");
  await expect(card).toContainText(`Tea ${tag}`);
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Spend saved");
  await expect(tell).toBeHidden();
  await expect(page.getByRole("button", { name: `Tea ${tag} Rs 120` })).toBeVisible();

  // Two lines: two cards, Save both.
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  await box.fill(`bun ${tag} 80\nbus ${tag} 50`);
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByLabel("Spend · Free money")).toHaveCount(2);
  await tell.getByRole("button", { name: "Save both" }).click();
  await expect(tell).toBeHidden();
  await expect(page.getByRole("button", { name: `Bun ${tag} Rs 80` })).toBeVisible();
  await expect(page.getByRole("button", { name: `Bus ${tag} Rs 50` })).toBeVisible();

  // Change: the spend sheet, filled in.
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  await box.fill(`cake ${tag} 300`);
  await tell.getByRole("button", { name: "Read it" }).click();
  await tell.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByTestId("sheet-amount")).toHaveText("Rs 300");
  await expect(sheet.getByLabel("Note")).toHaveValue(`Cake ${tag}`);
  await sheet.getByRole("button", { name: "Close" }).click();

  // Something it can't do yet: says so, with the way there.
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  await box.fill("salary 250,000 came in");
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByRole("status")).toContainText("I can't do that from a sentence yet");
  await expect(tell.getByRole("link", { name: "Open Salary day" })).toBeVisible();
});
