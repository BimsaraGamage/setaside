import { expect, test } from "@playwright/test";
import { openPerson, signInFreshToToday } from "./helpers";

// Journey: split a bill (SAB-91, spec 9). A demo user of its own, so free money starts at Rs 90,000.

test("split a bill three ways from Add a spend, then one person pays back", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await expect(page.getByTestId("free-money")).toHaveText("Rs 90,000");

  // From Add a spend: Split with others.
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page
    .getByRole("dialog", { name: "Add a spend" })
    .getByRole("link", { name: "Split with others" })
    .click();
  await expect(page.getByRole("heading", { name: "Split a bill" })).toBeVisible();
  // The choice of who paid has no box of its own round it (SAB-145).
  await expect(page.getByRole("group", { name: "Paid by" })).toHaveCSS("border-top-width", "0px");
  await page.getByLabel("What").fill("Drinks night food");
  await page.getByLabel("Total (LKR)").fill("9000");
  await page.getByLabel("Person 1", { exact: true }).fill("Janith");
  await page.getByRole("button", { name: "+ add person" }).click();
  await page.getByLabel("Person 2", { exact: true }).fill("Niyomal");
  // Equal by default: Rs 3,000 each, me included.
  await expect(page.getByTestId("split-my-share")).toContainText("Rs 3,000");
  await expect(page.getByTestId("split-share-1")).toHaveText("Rs 3,000");
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Split Rs 9,000 with 2 people");

  // Three entries: my share as a spend, and two people who owe me, each with its back-by date.
  await expect(page.getByTestId("person-owed-Janith")).toContainText("Owes you Rs 3,000");
  await expect(page.getByTestId("person-owed-Niyomal")).toContainText("Owes you Rs 3,000");
  await page.getByRole("button", { name: /Janith/ }).click();
  await expect(page.getByTestId("person-entry")).toContainText("back by");
  // Back goes where the split started, Today, not to the used form (SAB-97).
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("free-money")).toBeVisible();
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /^Spends/ }).click();
  await expect(page.getByText("Drinks night food")).toBeVisible();
  await page.getByRole("link", { name: "← Back" }).click();

  // The whole bill left free money now.
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 81,000");

  // Janith pays back: that share comes back.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await openPerson(page, "Janith");
  await page.getByRole("link", { name: "Got it back" }).click();
  await expect(page.getByLabel("Amount (LKR)")).toHaveValue("3000");
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(page.getByRole("status")).toContainText("Got Rs 3,000 back from Janith");
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 84,000");
});

test("someone else paid: only my share, owed to them", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: "Split a bill" }).click();
  await page.getByLabel("What").fill("Bottles");
  await page.getByLabel("Total (LKR)").fill("12000");
  await page.getByRole("radio", { name: "Someone else paid" }).check();
  await page.getByLabel("Who paid").fill("Shameera");
  await page.getByLabel("Shared by (people, you included)").fill("4");
  await expect(page.getByTestId("split-my-share")).toContainText("Rs 3,000");
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("you owe Shameera Rs 3,000");
  await expect(page.getByTestId("person-owed-Shameera")).toContainText("You owe Rs 3,000");
  // Its payback is a week away, before the salary day or after: free money drops by my share at most.
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText(/Rs (87,000|90,000)/);
});

test("several paid: I collect, then money back is kept for a payback (SAB-100)", async ({ page }) => {
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: "Split a bill" }).click();
  await page.getByLabel("What").fill("Party bill");
  await page.getByLabel("Total (LKR)").fill("9000");
  await page.getByRole("radio", { name: "Several paid" }).check();
  await page.getByLabel("Payer 1", { exact: true }).fill("Dilka");
  await page.getByLabel("Paid, payer 1 (LKR)").fill("6000");
  await page.getByLabel("Payer 2", { exact: true }).fill("Shameera");
  await expect(page.getByTestId("split-payers-left")).toContainText("Rs 3,000");
  await page.getByLabel("Paid, payer 2 (LKR)").fill("3000");
  await expect(page.getByTestId("split-payers-left")).toHaveText("What they paid adds up to the total.");
  // Paid back after the next salary day (pay day 25): coming up, so money back can be kept for it.
  const later = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  await page.getByLabel("I pay them back by").fill(later);
  await page.getByLabel("Person 1", { exact: true }).fill("Janith");
  await expect(page.getByTestId("split-my-share")).toContainText("Rs 4,500");
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("you pay back Dilka and Shameera");

  // Owed both ways, kept together on the split's page.
  await expect(page.getByTestId("person-owed-Dilka")).toContainText("You owe Rs 6,000");
  await expect(page.getByTestId("person-owed-Shameera")).toContainText("You owe Rs 3,000");
  await expect(page.getByTestId("person-owed-Janith")).toContainText("Owes you Rs 4,500");
  await page.getByRole("button", { name: /Janith/ }).click();
  await expect(page.getByTestId("person-entry")).toContainText("Part of Party bill");
  await page.getByRole("link", { name: /^Party bill/ }).click();
  await expect(page.getByRole("heading", { name: "Party bill" })).toBeVisible();
  await expect(page.getByTestId("split-total")).toHaveText("Total Rs 9,000");
  await expect(page.getByText("my share Rs 4,500")).toBeVisible();
  await expect(page.getByRole("region", { name: "Who paid" })).toContainText("Dilka");
  await expect(page.getByRole("region", { name: "Who owes me" })).toContainText("Rs 4,500");
  // Back to People, then to Money, where the main navigation shows.
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  const before = await page.getByTestId("free-money").textContent();

  // Janith pays back: kept for a payback of the same bill, on at first, so free money does not rise.
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /People/ }).click();
  await openPerson(page, "Janith");
  await page.getByRole("link", { name: "Got it back" }).click();
  await expect(page.getByLabel("Amount (LKR)")).toHaveValue("4500");
  await expect(page.getByRole("checkbox", { name: /Keep for/ })).toBeChecked();
  await expect(page.getByTestId("income-keep")).toContainText("Rs 4,500 stays set aside");
  // Off: the hint names the payback's own date (SAB-104), so two of one name can't be mixed up.
  await page.getByRole("checkbox", { name: /Keep for/ }).uncheck();
  await expect(page.getByTestId("income-keep")).toContainText(/^Due \w{3} \d{1,2} \w{3}, after salary day/);
  await page.getByRole("checkbox", { name: /Keep for/ }).check();
  await expect(page.getByTestId("income-split")).toContainText("Rs 0");
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(page.getByRole("status")).toContainText(/Got Rs 4,500 back from Janith · Rs 4,500 kept for/);
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText(before ?? "");
});
