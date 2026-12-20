import { expect, test } from "@playwright/test";
import { signInFreshToToday, signInToToday } from "./helpers";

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

// SAB-123: a bank message pasted into Tell it. An ATM one is Move money from the bank into the purse,
// the odd rupees a bank fee. Made-up bank and account; a fresh demo user so the places are its own.
test("tell it a pasted ATM message: move money into the purse and the fee as a spend", async ({ page }) => {
  await signInFreshToToday(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Where my money is/ }).click();
  for (const [name, holds] of [
    ["Lotus Bank", "50,000"],
    ["Purse", "2,000"],
  ] as const) {
    await page.getByRole("link", { name: /\+ Add (a|another) place/ }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("It holds now (LKR)").fill(holds);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toContainText(`${name} added`);
  }
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();

  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  await tell
    .getByLabel("What happened")
    .fill(
      "Dear Sir/Madam, Your A/C 123-4567****01 has been debited by Rs. 5005.00 (ATM @10:15) from Lotus Bank account",
    );
  await tell.getByRole("button", { name: "Read it" }).click();
  const move = tell.getByLabel("Move money · cash out");
  await expect(move).toContainText("Rs 5,000");
  await expect(move).toContainText("From Lotus Bank");
  await expect(move).toContainText("Into Purse");
  await expect(tell.getByLabel("Spend · Free money")).toContainText("Rs 5");
  await tell.getByRole("button", { name: "Save both" }).click();
  await expect(tell).toBeHidden();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Where my money is/ }).click();
  await expect(page.getByTestId("place-balance-Purse")).toHaveText("Rs 7,000");
  await expect(page.getByTestId("place-balance-Lotus Bank")).toHaveText("Rs 44,995");
});
