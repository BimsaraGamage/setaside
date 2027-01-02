import { expect, type Page, test } from "@playwright/test";
import { signInFresh, signInFreshToToday } from "./helpers";

// Journeys: where my money is (tickets SAB-50, SAB-51 and SAB-52, spec 6 and 16). A demo user of its
// own, so free money starts at Rs 90,000 and there are no places yet.

/** A spend from the spend sheet; `from` picks the place it is paid from (none: the one the sheet starts on). */
async function addSpend(page: Page, digits: string, from?: string) {
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  for (const d of digits) await sheet.getByRole("button", { name: d, exact: true }).click();
  if (from) await sheet.getByLabel("Paid from").selectOption({ label: from });
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
}

async function addPlace(page: Page, name: string, holds: string, kept = false) {
  await page.getByRole("link", { name: /\+ Add (a|another) place/ }).click();
  await page.getByLabel("Name").fill(name);
  if (kept) await page.getByRole("radio", { name: "Kept aside" }).click();
  await page.getByLabel("It holds now (LKR)").fill(holds);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText(`${name} added`);
}

test("add places, type their balances, see them follow spends, payments and moves", async ({ page }) => {
  // A long journey: 23 to 30 s on GitHub's slow days, with nothing stuck.
  test.slow();
  const main = page.getByRole("navigation", { name: "Main" });
  await signInFreshToToday(page);
  await expect(page.getByTestId("free-money")).toHaveText("Rs 90,000");
  // No place yet: nothing about places on Today.
  await expect(page.getByTestId("places-line")).toHaveCount(0);
  await expect(page.getByTestId("today-cover")).toHaveCount(0);

  await main.getByRole("link", { name: "Money" }).click();
  await expect(page.getByTestId("money-places")).toContainText("Add a place");
  await page.getByRole("link", { name: /Where my money is/ }).click();

  // The kept-aside bank first, then cash in hand: free money is counted in hand first.
  await addPlace(page, "Lotus", "60,000", true);
  await addPlace(page, "In hand", "20,000");
  await expect(page.getByTestId("place-balance-In hand")).toHaveText("Rs 20,000");
  await expect(page.getByTestId("place-can-spend-In hand")).toHaveText("Can spend Rs 20,000");
  await expect(page.getByTestId("place-can-spend-Lotus")).toHaveText("Can spend Rs 60,000");
  await expect(page.getByTestId("places-total-LKR")).toHaveText("Rs 80,000");
  await expect(page.getByTestId("places-difference-LKR")).toHaveText("Rs 10,000 to find");
  // Nothing set aside yet: free money Rs 90,000, Rs 80,000 once the gap is taken off.
  await expect(page.getByTestId("places-free-LKR")).toHaveText("Rs 90,000");
  await expect(page.getByTestId("places-after-LKR")).toHaveText("Rs 80,000 once the gap is taken off");
  await expect(page.getByTestId("places-cover-LKR")).toContainText("Your places cover everything set aside");

  // Set balance: the bank holds Rs 70,000 after all; Undo puts Rs 60,000 back.
  await page.getByRole("link", { name: "Check Lotus" }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 60,000");
  await page.getByLabel("It holds now (LKR)").fill("70000");
  await page.getByRole("button", { name: "Set balance" }).click();
  await expect(page.getByRole("status")).toContainText("Lotus set to Rs 70,000");
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 70,000");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 60,000");
  await page.getByLabel("It holds now (LKR)").fill("70000");
  await page.getByRole("button", { name: "Set balance" }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 70,000");
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Matches what the app counts");

  // In hand moves above the bank; the amounts stay (it is the For spending one either way).
  await page.getByRole("link", { name: /In hand/ }).click();
  await page.getByRole("button", { name: "Move up" }).click();
  await expect(page.getByRole("status")).toContainText("Order changed");
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByRole("region", { name: "Places" }).getByRole("link").first()).toContainText(
    "In hand",
  );

  // Today: what can be spent from each place. A spend starts on the first For spending place (no extra
  // tap) and comes out of it by itself.
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("money-places")).toContainText("Rs 90,000");
  await main.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("places-line")).toHaveText("In hand Rs 20,000 · Lotus Rs 70,000");
  // The cover glance (SAB-114): nothing set aside yet, so all Rs 90,000 is left; it opens the page.
  await expect(page.getByTestId("today-cover-after-LKR")).toHaveText("Rs 90,000 left");
  await expect(page.getByTestId("today-cover-LKR")).toContainText("Your places cover it");
  await page.getByTestId("today-cover").click();
  await expect(page.getByTestId("places-free-LKR")).toHaveText("Rs 90,000");
  await page.goBack();
  await addSpend(page, "500");
  await expect(page.getByTestId("free-money")).toHaveText("Rs 89,500");
  await expect(page.getByTestId("places-line")).toHaveText("In hand Rs 19,500 · Lotus Rs 70,000");
  // Undo puts the money back in the place.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("places-line")).toHaveText("In hand Rs 20,000 · Lotus Rs 70,000");
  await addSpend(page, "500");
  await expect(page.getByTestId("places-line")).toHaveText("In hand Rs 19,500 · Lotus Rs 70,000");

  // Paid from the bank: the sheet remembers it for the next spend.
  await addSpend(page, "1000", "Lotus");
  await expect(page.getByTestId("places-line")).toHaveText("In hand Rs 19,500 · Lotus Rs 69,000");
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByLabel("Paid from").locator("option:checked")).toHaveText("Lotus");
  await sheet.getByRole("button", { name: "Close" }).click();

  // The places still match what the app counts: nothing was typed again.
  await page.getByTestId("places-line").click();
  await expect(page.getByTestId("place-balance-In hand")).toHaveText("Rs 19,500");
  await expect(page.getByTestId("place-balance-Lotus")).toHaveText("Rs 69,000");
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Matches what the app counts");

  // Move money: Rs 5,000 from the bank into the hand, like an ATM; free money stays. Undo takes it back.
  await page.getByRole("button", { name: "Move money" }).click();
  const moving = page.getByRole("region", { name: "Move money" });
  await moving.getByLabel("From").selectOption({ label: "Lotus" });
  await expect(moving.getByLabel("To").locator("option:checked")).toHaveText("In hand");
  await moving.getByLabel("Amount (LKR)").fill("5000");
  await moving.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Moved Rs 5,000 · Lotus → In hand");
  await expect(page.getByTestId("place-balance-In hand")).toHaveText("Rs 24,500");
  await expect(page.getByTestId("place-balance-Lotus")).toHaveText("Rs 64,000");
  await expect(page.getByTestId("places-total-LKR")).toHaveText("Rs 88,500");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("place-balance-In hand")).toHaveText("Rs 19,500");
  await expect(page.getByTestId("place-balance-Lotus")).toHaveText("Rs 69,000");

  // A place's page: what it held when set and what went out since.
  await page.getByRole("link", { name: /Lotus/ }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 69,000");
  await expect(page.getByTestId("place-since")).toHaveText("Rs 70,000 when set · Rs 1,000 out since");
  await page.getByRole("link", { name: "← Back" }).click();

  // A bill paid from the bank comes out of it; free money already had it set aside.
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: "+ Add" }).click();
  await page.getByLabel("Name").fill("Rent");
  await page.getByLabel("Amount (LKR)").fill("30000");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("link", { name: / Rent / }).click();
  await page.getByRole("link", { name: "Pay", exact: true }).click();
  await expect(page.getByLabel("Paid from").locator("option:checked")).toHaveText("Lotus");
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Rent paid · finished");
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Where my money is/ }).click();
  await expect(page.getByTestId("place-balance-Lotus")).toHaveText("Rs 39,000");
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Matches what the app counts");

  // A spend out of no place leaves the places Rs 200 above what the app counts.
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await addSpend(page, "200", "No place");
  await page.getByTestId("places-line").click();
  await expect(page.getByTestId("places-difference-LKR")).toContainText(
    "Rs 200 more than the app counts: income not entered?",
  );

  // Delete asks once more for a place with a balance.
  await page.getByRole("link", { name: /In hand/ }).click();
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(page.getByRole("status")).toContainText("In hand deleted");
  await expect(page.getByTestId("place-balance-In hand")).toHaveCount(0);
  await expect(page.getByTestId("place-balance-Lotus")).toHaveText("Rs 39,000");
});

test("low balance: an Alert below level on a place, listed on Today while below it, opening the place (SAB-102)", async ({
  page,
}) => {
  const main = page.getByRole("navigation", { name: "Main" });
  const reminders = page.getByRole("region", { name: "Reminders" });
  // From a place's page: back to the places, back to Money, then Today.
  const toToday = async () => {
    await page.getByRole("link", { name: "← Back" }).click();
    await page.getByRole("link", { name: "← Back" }).click();
    await main.getByRole("link", { name: "Today" }).click();
  };
  await signInFreshToToday(page);
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Where my money is/ }).click();
  await addPlace(page, "In hand", "1,500");

  // Alert below Rs 1,000: not low yet.
  await page.getByRole("link", { name: /^In hand/ }).click();
  await expect(page.getByTestId("place-alert-now")).toHaveText("No alert");
  await page.getByLabel("Alert below (LKR)").fill("1000");
  await page.getByRole("button", { name: "Save alert" }).click();
  await expect(page.getByRole("status")).toContainText("Alert below Rs 1,000");
  await expect(page.getByTestId("place-alert-now")).toHaveText("Rs 1,000");
  await toToday();
  await expect(page.getByTestId("allowance")).toBeVisible();
  await expect(page.locator('[data-kind="low_balance"]')).toHaveCount(0);

  // A spend out of it takes it below: listed, and tapping it opens the place.
  await addSpend(page, "700");
  await expect(reminders.getByText("In hand is low: Rs 800 · alert below Rs 1,000")).toBeVisible();
  await reminders.getByRole("link", { name: /In hand is low/ }).click();
  await expect(page.getByRole("heading", { name: "In hand", level: 1 })).toBeVisible();

  // No alert: gone from Today.
  await page.getByRole("button", { name: "No alert" }).click();
  await expect(page.getByRole("status")).toContainText("No alert for In hand");
  // Opened from Today: Back goes straight there.
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("allowance")).toBeVisible();
  await expect(page.locator('[data-kind="low_balance"]')).toHaveCount(0);
});

test("income, money lent, savings and the salary move their place; salary day starts in hand from the places", async ({
  page,
}) => {
  const main = page.getByRole("navigation", { name: "Main" });
  const places = async () => {
    await main.getByRole("link", { name: "Money" }).click();
    await page.getByRole("link", { name: /Where my money is/ }).click();
  };
  await signInFreshToToday(page);
  await places();
  await addPlace(page, "Bank", "70,000", true);
  await addPlace(page, "In hand", "20,000");
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Matches what the app counts");

  // Extra income: the sheet starts on the first For spending place; this one landed in the bank.
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("link", { name: /^Add income/ }).click();
  await page.getByLabel("Amount (LKR)").fill("5000");
  await expect(page.getByLabel("Received in").locator("option:checked")).toHaveText("In hand");
  await page.getByLabel("Received in").selectOption({ label: "Bank" });
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(page.getByRole("status")).toContainText("Income added");

  // Money lent comes out of the hand: money out remembers its own place, apart from money in.
  await page.getByRole("link", { name: /People/ }).click();
  await page.getByRole("link", { name: "I lent money" }).click();
  await page.getByLabel("To whom").fill("Nimal");
  await page.getByLabel("Amount (LKR)").fill("2000");
  await expect(page.getByLabel("Paid from").locator("option:checked")).toHaveText("In hand");
  await page.getByRole("button", { name: "Lend" }).click();
  await expect(page.getByRole("status")).toContainText("Lent Rs 2,000 to Nimal");

  // Put in savings: money from outside; it starts on the bank, where money came in last.
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("link", { name: /^Savings/ }).click();
  await page.getByRole("link", { name: "Put in" }).click();
  await page.getByLabel("Amount (LKR)").fill("3000");
  await expect(page.getByLabel("Received in").locator("option:checked")).toHaveText("Bank");
  await page.getByRole("button", { name: "Put in" }).click();
  await expect(page.getByRole("status")).toContainText("Rs 3,000 put in savings");
  // Taken out into free money, the money stays where it is: no place is asked.
  await page.getByRole("link", { name: "Take out" }).click();
  await expect(page.getByLabel("Amount (LKR)")).toBeVisible();
  await expect(page.getByLabel("Received in")).toHaveCount(0);
  await expect(page.getByLabel("Paid from")).toHaveCount(0);
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("link", { name: "← Back" }).click();

  // Nothing was typed again: the places still match the app.
  await page.getByRole("link", { name: /Where my money is/ }).click();
  await expect(page.getByTestId("place-balance-Bank")).toHaveText("Rs 78,000");
  await expect(page.getByTestId("place-balance-In hand")).toHaveText("Rs 18,000");
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Matches what the app counts");
  await page.getByRole("link", { name: /Bank/ }).click();
  await expect(page.getByTestId("place-since")).toHaveText("Rs 70,000 when set · Rs 8,000 in since");
  await page.getByRole("link", { name: "← Back" }).click();

  // Rs 1,000 of cash was spent and never entered: the hand holds Rs 17,000.
  await page.getByRole("link", { name: /In hand/ }).click();
  await page.getByLabel("It holds now (LKR)").fill("17000");
  await page.getByRole("button", { name: "Set balance" }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 17,000");
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("places-difference-LKR")).toHaveText("Rs 1,000 to find");

  // Salary day: the salary lands in the bank (where money came in last).
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
  await page.getByRole("link", { name: "Salary arrived" }).click();
  await page.getByLabel("Salary (LKR)").fill("100000");
  await expect(page.getByLabel("Received in").locator("option:checked")).toHaveText("Bank");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Last cycle's unpaid commitments" })).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();

  // Step 3: the leftover is Rs 93,000; in hand starts Rs 1,000 lower, from the places.
  await expect(page.getByTestId("leftover")).toHaveText("Rs 93,000");
  await expect(page.getByLabel("Actually have in hand (LKR)")).toHaveValue("92000");
  await expect(page.getByTestId("in-hand-from-places")).toHaveText(
    "From your places: they hold Rs 1,000 less than the app counts. Clear it to keep the leftover.",
  );
  await expect(page.getByTestId("leftover-to-cycle")).toHaveText("Rs 92,000");
  // Cleared, the leftover stands; typed again, it is what was typed.
  await page.getByLabel("Actually have in hand (LKR)").fill("");
  await expect(page.getByTestId("leftover-to-cycle")).toHaveText("Rs 93,000");
  await expect(page.getByTestId("in-hand-from-places")).toHaveCount(0);
  await page.getByLabel("Actually have in hand (LKR)").fill("92000");
  for (const heading of ["This cycle's commitments", "Pots", "Next salary day", "Summary"]) {
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
  await expect(page.getByTestId("salary-day-free")).toHaveText("Rs 192,000");
  await page.getByRole("button", { name: "Start new cycle" }).click();
  await expect(page.getByRole("status")).toContainText("New cycle started");

  // The bank has the salary; with the leftover corrected, the places match the app again.
  await expect(page.getByTestId("places-line")).toHaveText("Bank Rs 175,000 · In hand Rs 17,000");
  await page.getByTestId("places-line").click();
  await expect(page.getByTestId("place-balance-Bank")).toHaveText("Rs 178,000");
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Matches what the app counts");

  // Undo salary day takes the salary out of the bank again.
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Plan" }).click();
  const thisCycle = page.getByRole("region", { name: "This cycle" });
  await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
  await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
  await expect(page.getByRole("status")).toContainText("Salary day undone");
  await places();
  await expect(page.getByTestId("place-balance-Bank")).toHaveText("Rs 78,000");
  await expect(page.getByTestId("place-balance-In hand")).toHaveText("Rs 17,000");
});

// SAB-151: one gap, the same amount on Today, Where my money is and Savings, and the step that closes it.
test("the money to find: the same amount on every screen, closed by adding the missed spend", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const put = { id: crypto.randomUUID(), kind: "put_in", amountMinor: 5_000_000 };
  expect((await page.request.post("/api/savings-movements", { data: put })).ok()).toBe(true);
  await page.reload();
  await page.goto("/#Places");
  // The app counts Rs 140,000: Rs 90,000 free and Rs 50,000 savings.
  await addPlace(page, "Bank", "40,000");
  const gap = page.getByTestId("places-gap-LKR");
  await expect(page.getByTestId("places-difference-LKR")).toHaveText("Rs 100,000 to find");
  await expect(gap).toContainText("Your places hold Rs 40,000. The app counts Rs 140,000.");
  await expect(gap).toContainText("Rs 10,000 of your Rs 50,000 savings is not in your places.");
  await expect(page.getByTestId("places-app-LKR")).toHaveText("Rs 140,000");
  await page.goto("/#Today");
  await expect(page.getByTestId("today-cover-after-LKR")).toHaveText("Rs 100,000 to find");
  await expect(page.getByTestId("today-cover-LKR")).toContainText("Rs 10,000 of it is savings");
  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-missing-LKR")).toContainText("Part of the Rs 100,000 to find.");

  // Balances checked: the bank holds Rs 133,500, so only a spend is missing.
  await page.goto("/#Places");
  await gap.getByRole("link", { name: "Check Bank" }).click();
  await page.getByLabel("It holds now (LKR)").fill("133500");
  await page.getByRole("button", { name: "Set balance" }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 133,500");
  await page.goto("/#Today");
  await expect(page.getByTestId("today-cover-LKR")).toContainText("Rs 6,500 to find");
  await page.getByTestId("today-cover").click();
  await expect(page.getByTestId("places-difference-LKR")).toHaveText("Rs 6,500 to find");

  // The bank's balance misses it already: the spend starts on No place, and the gap closes.
  await gap.getByRole("button", { name: "Add the spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByLabel("Paid from").locator("option:checked")).toHaveText("No place");
  await expect(sheet.getByTestId("sheet-missed")).toBeVisible();
  for (const d of "6500") await sheet.getByRole("button", { name: d, exact: true }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(gap).toHaveCount(0);
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Matches what the app counts");
  await expect(page.getByTestId("place-balance-Bank")).toHaveText("Rs 133,500");

  // The next ordinary spend starts on the bank again.
  await page.goto("/#Today");
  await page.getByRole("button", { name: "Add a spend" }).click();
  await expect(sheet.getByLabel("Paid from").locator("option:checked")).toHaveText("Bank");
});

// SAB-218: nothing is free, so the whole gap counts as savings; still it was made by the balance just typed.
test("a balance typed lower than the app had: the gap names that place, and its spend closes it", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const put = { id: crypto.randomUUID(), kind: "put_in", amountMinor: 10_000_000 };
  expect((await page.request.post("/api/savings-movements", { data: put })).ok()).toBe(true);
  const dueOn = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  const rent = { id: crypto.randomUUID(), name: "Rent", plannedMinor: 9_000_000, dueOn };
  expect((await page.request.post("/api/commitments", { data: rent })).ok()).toBe(true);
  await page.reload();
  await page.goto("/#Places");
  await addPlace(page, "Bank", "185,000");
  await addPlace(page, "Cash", "5,000");
  const difference = page.getByTestId("places-difference-LKR");
  await expect(difference).toContainText("Matches what the app counts");
  const setCash = async (rupees: string) => {
    await page.goto("/#Places");
    await page.getByTestId("place-balance-Cash").click();
    await page.getByLabel("It holds now (LKR)").fill(rupees);
    await page.getByRole("button", { name: "Set balance" }).click();
    await expect(page.getByRole("status")).toContainText("Cash set to");
    await page.goto("/#Places");
  };
  await setCash("4600");

  const gap = page.getByTestId("places-gap-LKR");
  await expect(difference).toHaveText("Rs 400 to find");
  await expect(gap).toContainText(
    "Cash was set Rs 400 lower than the app had. Most likely a spend is not entered yet.",
  );
  await expect(gap).toContainText("Cash's balance was set");
  await expect(gap.getByRole("link", { name: "Check Bank" })).toHaveCount(0);
  // The spend first, then that place, and Lower savings last.
  const steps = gap.getByRole("button").or(gap.getByRole("link"));
  await expect(steps).toHaveText(["Add the spend", "Check Cash", "Lower savings by Rs 400"]);

  // Set lower once more: only the last typed balance is known, so the rest is looked for elsewhere.
  await setCash("4500");
  await expect(difference).toHaveText("Rs 500 to find");
  await expect(gap).toContainText("Cash was set Rs 100 lower than the app had: a part of the gap.");
  await expect(steps).toHaveText(["Check Bank", "Add the spend", "Lower savings by Rs 500"]);

  // The spend starts on No place, closes the gap, and Cash keeps what was typed.
  await gap.getByRole("button", { name: "Add the spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByLabel("Paid from").locator("option:checked")).toHaveText("No place");
  for (const d of "500") await sheet.getByRole("button", { name: d, exact: true }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(difference).toContainText("Matches what the app counts");
  await expect(page.getByTestId("place-balance-Cash")).toHaveText("Rs 4,500");
  // Nothing was free, so that spend is honestly Rs 500 too many; savings stay whole.
  await expect(page.getByTestId("places-short-LKR")).toContainText("Rs 500 short");
  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 100,000");
  await expect(page.getByTestId("savings-missing-LKR")).toHaveCount(0);
});

test("an overspend starts from what the places hold, and is corrected, taken and undone (SAB-167)", async ({
  page,
}) => {
  await signInFreshToToday(page);
  // Rs 90,000 held, Rs 40,000 of it set aside for Rent, Rs 60,000 spent: Rs 10,000 overspent.
  const dueOn = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  const rent = { id: crypto.randomUUID(), name: "Rent", plannedMinor: 4_000_000, dueOn };
  expect((await page.request.post("/api/commitments", { data: rent })).ok()).toBe(true);
  await page.reload();
  await addSpend(page, "60000");
  const bank = { id: crypto.randomUUID(), name: "Bank" };
  const holds = async (amountMinor: number, first = false) => {
    const balance = { id: crypto.randomUUID(), amountMinor };
    const res = first
      ? await page.request.post("/api/places", { data: { ...bank, balance } })
      : await page.request.post(`/api/places/${bank.id}/checks`, { data: balance });
    expect(res.ok()).toBe(true);
  };
  const difference = async (text: string) => {
    await page.goto("/#Places");
    await page.reload();
    await expect(page.getByTestId("places-difference-LKR")).toContainText(text);
  };
  const toStep3 = async () => {
    await page.goto("/#SalaryDay");
    await page.reload();
    await page.getByLabel("Salary (LKR)").fill("100000");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("radio", { name: /^Carry/ }).click();
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByTestId("overspend")).toHaveText("Rs 10,000");
  };
  const over = page.getByLabel("Actually overspent by (LKR)");
  const have = page.getByLabel("Actually have in hand (LKR)");
  const take = page.getByRole("radio", { name: "Take it from the new cycle" });
  const ignore = page.getByRole("radio", { name: "Ignore it" });
  const next = page.getByRole("button", { name: "Next" });

  // No places: the overspend stands, and nothing is picked or claimed.
  await toStep3();
  await expect(over).toHaveValue("");
  await expect(take).toHaveAttribute("aria-checked", "false");
  await expect(ignore).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("ignore-note")).toHaveText(
    "Ignore it: the overspend won't be taken off the new cycle.",
  );
  await expect(next).toBeDisabled();

  // The bank holds Rs 40,000, all of it for Rent: nothing left, nothing overspent.
  await holds(4_000_000, true);
  await toStep3();
  await expect(have).toHaveValue("0");
  await expect(take).toHaveCount(0);
  await expect(page.getByTestId("leftover-to-cycle")).toHaveText("Rs 0");
  await expect(next).toBeEnabled();
  // Cleared, the overspend stands as the app counts it, and is asked.
  await have.fill("");
  await expect(take).toHaveAttribute("aria-checked", "false");
  await expect(next).toBeDisabled();

  // Rs 44,000: Rs 4,000 left after all, split like any leftover.
  await holds(4_400_000);
  await toStep3();
  await expect(have).toHaveValue("4000");
  await expect(page.getByTestId("leftover-to-cycle")).toHaveText("Rs 4,000");

  // Rs 28,000: Rs 2,000 was never entered. Really Rs 12,000 overspent, "Take it" picked already.
  await holds(2_800_000);
  await toStep3();
  await expect(over).toHaveValue("12000");
  await expect(page.getByTestId("in-hand-from-places")).toHaveText(
    "From your places: they hold Rs 2,000 less than the app counts. Clear it to keep the overspend.",
  );
  await expect(take).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("ignore-note")).toHaveText(
    "Ignore it: the new cycle will count Rs 12,000 more than your places hold.",
  );
  const toSummary = async () => {
    for (const heading of ["This cycle's commitments", "Pots", "Next salary day", "Summary"]) {
      await next.click();
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    }
  };
  // Ignored: picked instead of Take, and nothing comes off the new cycle.
  await ignore.click();
  await expect(ignore).toHaveAttribute("aria-checked", "true");
  await expect(take).toHaveAttribute("aria-checked", "false");
  await toSummary();
  await expect(page.getByTestId("salary-day-free")).toHaveText("Rs 100,000");
  // Taken: all Rs 12,000 of it.
  await toStep3();
  await take.click();
  await expect(ignore).toHaveAttribute("aria-checked", "false");
  await toSummary();
  await expect(page.getByTestId("salary-day-free")).toHaveText("Rs 88,000");
  await page.getByRole("button", { name: "Start new cycle" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 88,000");
  await difference("Matches what the app counts");

  // Past says both amounts.
  await page.goto("/#Past");
  await page.getByText("Overspent by Rs 10,000").click();
  await expect(page.getByTestId("past-ending")).toHaveText(
    "Overspent by Rs 10,000Really Rs 12,000 · Taken from the next cycle",
  );

  // Undone, the old cycle and its gap are back.
  await page.goto("/#Plan");
  const thisCycle = page.getByRole("region", { name: "This cycle" });
  await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
  await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
  await expect(page.getByRole("status")).toContainText("Salary day undone");
  await difference("Rs 2,000 to find");
});

test("a leftover the places show is an overspend is taken, ignored or kept, and undone (SAB-169)", async ({
  page,
}) => {
  await signInFreshToToday(page);
  // Rs 90,000 held, Rs 40,000 of it set aside for Rent, Rs 40,000 spent: Rs 10,000 left.
  const dueOn = await page.evaluate(() => new Date().toLocaleDateString("en-CA"));
  const rent = { id: crypto.randomUUID(), name: "Rent", plannedMinor: 4_000_000, dueOn };
  expect((await page.request.post("/api/commitments", { data: rent })).ok()).toBe(true);
  await page.reload();
  await addSpend(page, "40000");
  // The bank holds Rs 35,000, Rs 15,000 less than the app counts: really Rs 5,000 overspent.
  const balance = { id: crypto.randomUUID(), amountMinor: 3_500_000 };
  const bank = { id: crypto.randomUUID(), name: "Bank", balance };
  expect((await page.request.post("/api/places", { data: bank })).ok()).toBe(true);
  const difference = async (text: string) => {
    await page.goto("/#Places");
    await page.reload();
    await expect(page.getByTestId("places-difference-LKR")).toContainText(text);
  };
  const over = page.getByLabel("Actually overspent by (LKR)");
  const have = page.getByLabel("Actually have in hand (LKR)");
  const take = page.getByRole("radio", { name: "Take it from the new cycle" });
  const ignore = page.getByRole("radio", { name: "Ignore it" });
  const next = page.getByRole("button", { name: "Next" });
  const toNewCycle = page.getByTestId("leftover-to-cycle");
  const toStep3 = async () => {
    await page.goto("/#SalaryDay");
    await page.reload();
    await page.getByLabel("Salary (LKR)").fill("100000");
    await next.click();
    await page.getByRole("radio", { name: /^Carry/ }).click();
    await next.click();
    await expect(page.getByTestId("leftover")).toHaveText("Rs 10,000");
  };
  const toSummary = async () => {
    for (const heading of ["This cycle's commitments", "Pots", "Next salary day", "Summary"]) {
      await next.click();
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    }
  };

  await toStep3();
  await expect(over).toHaveValue("5000");
  await expect(page.getByTestId("in-hand-from-places")).toHaveText(
    "From your places: they hold Rs 15,000 less than the app counts. Clear it to keep the leftover.",
  );
  await expect(take).toHaveAttribute("aria-checked", "true");
  await expect(toNewCycle).toHaveCount(0);
  await expect(page.getByTestId("ignore-note")).toHaveText(
    "Ignore it: the new cycle will count Rs 5,000 more than your places hold.",
  );
  // Cleared, the leftover stands, split like any other.
  await over.fill("");
  await expect(take).toHaveCount(0);
  await expect(toNewCycle).toHaveText("Rs 10,000");
  // Some money in hand after all: typed as that, never as an overspend.
  await page.getByRole("button", { name: "I still have money in hand" }).click();
  await expect(have).toHaveValue("");
  await have.fill("4000");
  await expect(toNewCycle).toHaveText("Rs 4,000");
  await page.getByRole("button", { name: "I overspent" }).click();
  await expect(over).toHaveValue("5000");
  // Ignored: nothing comes off the new cycle.
  await ignore.click();
  await expect(ignore).toHaveAttribute("aria-checked", "true");
  await toSummary();
  await expect(page.getByTestId("salary-day-free")).toHaveText("Rs 100,000");

  // Taken: the new cycle counts what the places hold.
  await toStep3();
  await toSummary();
  await expect(page.getByTestId("salary-day-free")).toHaveText("Rs 95,000");
  await page.getByRole("button", { name: "Start new cycle" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 95,000");
  await difference("Matches what the app counts");
  await page.goto("/#Past");
  await page.getByText("Left over Rs 10,000").click();
  await expect(page.getByTestId("past-ending")).toHaveText(
    "Left over Rs 10,000Really overspent by Rs 5,000 · Taken from the next cycle",
  );

  // Undone, the old cycle and its gap are back.
  await page.goto("/#Plan");
  const thisCycle = page.getByRole("region", { name: "This cycle" });
  await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
  await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
  await expect(page.getByRole("status")).toContainText("Salary day undone");
  await difference("Rs 15,000 to find");
});

// SAB-176: the dollars to change are not labelled LKR, and the line under them says what they are for.
test("rupees short that the dollars cover: Today says how many dollars, and for what", async ({ page }) => {
  const id = () => crypto.randomUUID();
  await signInFresh(page);
  const { zone, today, expected } = await page.evaluate(() => ({
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    today: new Date().toLocaleDateString("en-CA"),
    expected: new Date(Date.now() + 9 * 864e5).toLocaleDateString("en-CA"),
  }));
  // Rs 40,000 of rent on Rs 10,000: Rs 30,000 short, $100 of the $1,000 at Rs 300.
  const rent = { id: id(), recurringId: id(), name: "Rent", currency: "LKR", plannedMinor: 4_000_000 };
  const firstUse = {
    settingsId: id(),
    cycleId: id(),
    incomeId: id(),
    salaryIncomeId: id(),
    countingRateId: id(),
    salaryCurrency: "USD",
    spendingCurrency: "LKR",
    homeTimeZone: zone,
    askedTimeZone: zone,
    usualPayDay: 25,
    heldMinor: 1_000_000,
    heldSalaryMinor: 1_000_00,
    countingRate: "300",
    expectedSalaryOn: expected,
    commitments: [{ ...rent, dueOn: today }],
    pots: [],
  };
  const res = await page.request.post("/api/first-use", { data: firstUse });
  expect(res.ok(), await res.text()).toBe(true);
  for (const [name, currency, amountMinor] of [
    ["Bank", "LKR", 1_000_000],
    ["Dollar account", "USD", 1_000_00],
  ]) {
    const place = { id: id(), name, currency, balance: { id: id(), amountMinor } };
    expect((await page.request.post("/api/places", { data: place })).ok()).toBe(true);
  }
  await page.goto("/#Today");
  await page.reload();
  const row = page.getByTestId("today-cover-LKR");
  await expect(row).toContainText("Covered once you change");
  await expect(page.getByTestId("today-cover-after-LKR")).toHaveText("$100");
  await expect(row).toContainText("For the Rs 30,000 short in LKR");
  await expect(row).not.toContainText("· LKR");
  // The dollar row keeps its words, amount and currency.
  await expect(page.getByTestId("today-cover-USD")).toContainText("Your places cover it · USD");
  await expect(page.getByTestId("today-cover-after-USD")).toHaveText("$900 left");
  for (const width of [320, 411]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.getByTestId("today-cover").evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    expect(await page.locator("html").evaluate((e) => e.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("rupees short that the dollars cover in part: the letter says how much, and Today's own over (SAB-218)", async ({
  page,
}) => {
  const id = () => crypto.randomUUID();
  await signInFresh(page);
  const { zone, today, expected } = await page.evaluate(() => ({
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    today: new Date().toLocaleDateString("en-CA"),
    expected: new Date(Date.now() + 9 * 864e5).toLocaleDateString("en-CA"),
  }));
  // Rs 40,000 of rent on Rs 10,000: Rs 30,000 short, and the $50 covers Rs 15,000 of it at Rs 300.
  const rent = { id: id(), recurringId: id(), name: "Rent", currency: "LKR", plannedMinor: 4_000_000 };
  const firstUse = {
    settingsId: id(),
    cycleId: id(),
    incomeId: id(),
    salaryIncomeId: id(),
    countingRateId: id(),
    salaryCurrency: "USD",
    spendingCurrency: "LKR",
    homeTimeZone: zone,
    askedTimeZone: zone,
    usualPayDay: 25,
    heldMinor: 1_000_000,
    heldSalaryMinor: 50_00,
    countingRate: "300",
    expectedSalaryOn: expected,
    commitments: [{ ...rent, dueOn: today }],
    pots: [],
  };
  const res = await page.request.post("/api/first-use", { data: firstUse });
  expect(res.ok(), await res.text()).toBe(true);
  for (const [name, currency, amountMinor] of [
    ["Bank", "LKR", 1_000_000],
    ["Dollar account", "USD", 50_00],
  ]) {
    const place = { id: id(), name, currency, balance: { id: id(), amountMinor } };
    expect((await page.request.post("/api/places", { data: place })).ok()).toBe(true);
  }
  await page.goto("/#Today");
  await page.reload();
  await expect(page.getByTestId("free-money")).toHaveText("-Rs 15,000");
  await expect(page.getByTestId("today-cover-after-LKR")).toHaveText("Rs 30,000 short");
  await page.goto("/#Places");
  const short = page.getByTestId("places-short-LKR");
  await expect(short).toContainText("Rs 30,000 short");
  await expect(short.getByTestId("places-short-partly")).toHaveText(
    "The $50 kept for it covers Rs 15,000 once changed. You are over by Rs 15,000.",
  );
  await expect(short.getByRole("link")).toHaveText(["Change dollars", "See what is set aside"]);
  for (const width of [320, 411]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.locator("html").evaluate((e) => e.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("dollars left that the places show are an overspend ask Take or Ignore, apart from rupees (SAB-170)", async ({
  page,
}) => {
  test.slow();
  const id = () => crypto.randomUUID();
  /** Rs 10,000 and $100 held; Rs 4,000 set aside for Water and some dollars for Netflix, both carried. */
  const start = async (netflixMinor: number, bankMinor: number, dollarsMinor: number) => {
    await page.context().clearCookies();
    await signInFresh(page);
    const { zone, today, expected } = await page.evaluate(() => ({
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      today: new Date().toLocaleDateString("en-CA"),
      expected: new Date(Date.now() + 9 * 864e5).toLocaleDateString("en-CA"),
    }));
    const bill = (name: string, currency: string, plannedMinor: number) => ({
      id: id(),
      recurringId: id(),
      name,
      currency,
      plannedMinor,
      dueOn: today,
    });
    const firstUse = {
      settingsId: id(),
      cycleId: id(),
      incomeId: id(),
      salaryIncomeId: id(),
      countingRateId: id(),
      salaryCurrency: "USD",
      spendingCurrency: "LKR",
      homeTimeZone: zone,
      askedTimeZone: zone,
      usualPayDay: 25,
      heldMinor: 1_000_000,
      heldSalaryMinor: 100_00,
      countingRate: "300",
      expectedSalaryOn: expected,
      commitments: [bill("Netflix", "USD", netflixMinor), bill("Water", "LKR", 400_000)],
      pots: [],
    };
    const res = await page.request.post("/api/first-use", { data: firstUse });
    expect(res.ok(), await res.text()).toBe(true);
    for (const [name, currency, amountMinor] of [
      ["Bank", "LKR", bankMinor],
      ["Dollar account", "USD", dollarsMinor],
    ]) {
      const place = { id: id(), name, currency, balance: { id: id(), amountMinor } };
      expect((await page.request.post("/api/places", { data: place })).ok()).toBe(true);
    }
  };
  const difference = async (currency: "LKR" | "USD", text: string) => {
    await page.goto("/#Places");
    await page.reload();
    await expect(page.getByTestId(`places-difference-${currency}`)).toContainText(text);
  };
  const rupees = page.getByRole("radiogroup", { name: "Overspend", exact: true });
  const dollars = page.getByRole("radiogroup", { name: "USD overspend" });
  const take = { name: "Take it from the new cycle" };
  const ignore = { name: "Ignore it" };
  const over = page.getByLabel("Actually overspent by (USD)");
  const have = page.getByLabel("Actually have in hand (USD)");
  const next = page.getByRole("button", { name: "Next" });
  const toCycle = page.getByTestId("salary-leftover-to-cycle");
  const toStep3 = async (left: string) => {
    await page.goto("/#SalaryDay");
    await page.reload();
    await page.getByLabel("Salary (USD)").fill("1000");
    await next.click();
    for (const name of ["Netflix", "Water"]) {
      await page
        .getByRole("region", { name })
        .getByRole("radio", { name: /^Carry/ })
        .click();
    }
    await next.click();
    await expect(page.getByTestId("salary-leftover")).toHaveText(left);
  };
  const toSummary = async () => {
    for (const heading of ["This cycle's commitments", "Pots", "Next salary day", "Summary"]) {
      await next.click();
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    }
  };

  // $80 and Rs 6,000 left; the places hold $95 and Rs 8,000 less: really $15 and Rs 2,000 overspent.
  await start(20_00, 200_000, 5_00);
  await toStep3("$80");
  await expect(over).toHaveValue("15");
  await expect(page.getByTestId("salary-in-hand-from-places")).toHaveText(
    "From your places: they hold $95 less than the app counts. Clear it to keep the leftover.",
  );
  await expect(dollars.getByRole("radio", take)).toHaveAttribute("aria-checked", "true");
  await expect(rupees.getByRole("radio", take)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("ignore-note").last()).toHaveText(
    "Ignore it: the new cycle will count $15 more than your places hold.",
  );
  await expect(toCycle).toHaveCount(0);
  // Cleared, the dollars left stand, split like any other.
  await over.fill("");
  await expect(dollars).toHaveCount(0);
  await expect(toCycle).toHaveText("$80");
  await page.getByRole("button", { name: "I still have money in hand" }).last().click();
  await expect(have).toHaveValue("");
  await have.fill("4");
  await expect(toCycle).toHaveText("$4");
  await page.getByRole("button", { name: "I overspent" }).click();
  await expect(over).toHaveValue("15");

  // Dollars ignored, rupees taken: $1,000 less $20 for the next Netflix, × 300, less Rs 2,000 and Rs 4,000
  // for the next Water.
  await dollars.getByRole("radio", ignore).click();
  await expect(rupees.getByRole("radio", take)).toHaveAttribute("aria-checked", "true");
  await toSummary();
  await expect(page.getByTestId("salary-day-free")).toHaveText("Rs 288,000");
  await page.getByRole("button", { name: "Start new cycle" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 288,000");
  // The $15 stays as a gap. Rupees are short here, so missing dollars count as changed into rupees
  // (spec 8): the same gap is said in rupees, $15 × 300.
  await difference("USD", "Matches what the app counts");
  await difference("LKR", "Rs 4,500 to find");
  const undo = async () => {
    await page.goto("/#Plan");
    const thisCycle = page.getByRole("region", { name: "This cycle" });
    await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
    await thisCycle.getByRole("button", { name: "Undo salary day" }).click();
    await expect(page.getByRole("status")).toContainText("Salary day undone");
  };
  await undo();
  await difference("USD", "$95 to find");

  // The other way round: $965 less $13.34 kept for Rs 4,000 (up to the cent), × 300.
  await toStep3("$80");
  await rupees.getByRole("radio", ignore).click();
  await expect(dollars.getByRole("radio", take)).toHaveAttribute("aria-checked", "true");
  await toSummary();
  await expect(page.getByTestId("salary-day-free")).toHaveText("Rs 285,498");
  await page.getByRole("button", { name: "Start new cycle" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 285,498");
  await difference("USD", "Matches what the app counts");
  await difference("LKR", "Rs 2,000 to find");
  await page.goto("/#Past");
  await page.getByText("Left over Rs 6,000").click();
  await expect(page.getByTestId("past-ending").last()).toContainText(
    "Really overspent by $15 · Taken from the next cycle",
  );

  // Exactly $0 left as counted: asked too. No rupees short: ignored, the gap is the $15 step 3 said.
  await start(100_00, 1_000_000, 85_00);
  await toStep3("$0");
  await expect(over).toHaveValue("15");
  await expect(dollars.getByRole("radio", take)).toHaveAttribute("aria-checked", "true");
  await expect(rupees).toHaveCount(0);
  await dollars.getByRole("radio", ignore).click();
  await toSummary();
  await page.getByRole("button", { name: "Start new cycle" }).click();
  // $900 × 300 and the Rs 6,000 left, less Rs 4,000.
  await expect(page.getByTestId("free-money")).toHaveText("Rs 272,000");
  await difference("USD", "$15 to find");
  await difference("LKR", "Matches what the app counts");
  await undo();
  await difference("USD", "$15 to find");
  await toStep3("$0");
  await toSummary();
  await page.getByRole("button", { name: "Start new cycle" }).click();
  // $885 × 300 and the Rs 6,000 left, less Rs 4,000.
  await expect(page.getByTestId("free-money")).toHaveText("Rs 267,500");
  await difference("USD", "Matches what the app counts");
});
