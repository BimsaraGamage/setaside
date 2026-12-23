import { expect, type Page, test } from "@playwright/test";
import { signInFresh, signInFreshToToday } from "./helpers";

// Use free money (SAB-128, spec 5 and 6). Fresh demo users of their own: free money starts at Rs 90,000.

const tabs = (page: Page) => page.getByRole("navigation", { name: "Main" });

async function toSavings(page: Page) {
  await tabs(page).getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /^Savings/ }).click();
}

/** A goal of Rs 300,000 with this much set aside for it now. Ends on Savings. */
async function addGoal(page: Page, shareNow: string) {
  await toSavings(page);
  await page.getByRole("link", { name: "+ New goal" }).click();
  await page.getByLabel("What for").fill("Laptop");
  await page.getByLabel("Target (LKR)").fill("300000");
  await page.getByLabel("Set aside now (LKR)").fill(shareNow);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Laptop goal saved");
}

async function addBill(page: Page, name: string, amount: string, everyCycle = false) {
  await tabs(page).getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: "+ Add" }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Amount (LKR)").fill(amount);
  if (everyCycle) await page.getByRole("checkbox", { name: /Every cycle/ }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Commitment saved");
}

test("send free money to a goal and to a bill on any day, see today's number first, and undo", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await addGoal(page, "10000");
  await page.getByRole("link", { name: "← Back" }).click();
  await addBill(page, "Rent", "30000");
  await tabs(page).getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 50,000");

  // To the goal: never more than is free; the new numbers show before sending.
  await page.getByRole("link", { name: /^Use free money/ }).click();
  await expect(page.getByTestId("free-now")).toHaveText("Rs 50,000");
  const sendButton = page.getByRole("button", { name: "Send" });
  await expect(sendButton).toBeDisabled();
  await page.getByRole("radio", { name: /Laptop/ }).check();
  await page.getByLabel("Amount (LKR)").fill("50001");
  await expect(page.getByText("More than is free (Rs 50,000).")).toBeVisible();
  await expect(sendButton).toBeDisabled();
  await page.getByLabel("Amount (LKR)").fill("20000");
  await expect(page.getByTestId("free-after")).toHaveText("Rs 30,000");
  const allowance = (await page.getByTestId("allowance-after").textContent()) ?? "";
  await sendButton.click();
  await expect(page.getByRole("status")).toContainText("Rs 20,000 sent to Laptop");
  await expect(page.getByTestId("free-money")).toHaveText("Rs 30,000");
  await expect(page.getByTestId("allowance")).toContainText(allowance);

  // To the bill: its amount grows; Undo puts it back.
  await page.getByRole("link", { name: /^Use free money/ }).click();
  await page.getByRole("radio", { name: /Rent/ }).check();
  await page.getByLabel("Amount (LKR)").fill("5000");
  await sendButton.click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 25,000");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 30,000");

  // The goal counts it, lists it, and opens the same page with itself picked.
  await toSavings(page);
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 20,000");
  await expect(page.getByText("To Laptop")).toBeVisible();
  await page.getByTestId("goal").click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 20,000 of Rs 300,000");
  await expect(page.getByText("From free money")).toBeVisible();
  await page.getByRole("link", { name: "Send free money to this goal" }).click();
  await expect(page.getByRole("radio", { name: /Laptop/ })).toBeChecked();
});

test("not enough to move a whole share: what can move now and what stays", async ({ page }) => {
  await signInFreshToToday(page);
  await addGoal(page, "60000");
  await page.getByRole("link", { name: "← Back" }).click();
  await addBill(page, "Rent", "50000");
  // Rs 90,000 held, Rs 110,000 set aside: Rs 20,000 short.
  await page.getByRole("link", { name: /Laptop Rs 0 of Rs 300,000/ }).click();
  await page.getByRole("link", { name: "Move", exact: true }).click();
  await expect(page.getByTestId("move-now")).toHaveText("Rs 40,000");
  await expect(page.getByTestId("stays-to-move")).toHaveText("Rs 20,000");
  await expect(page.getByLabel("Amount moved (LKR)")).toHaveValue("40000");
  await expect(page.getByRole("checkbox", { name: /This finishes it/ })).not.toBeChecked();
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Moved to savings");
  await page.goto("/#Today");
  await toSavings(page);
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 40,000");
  await page.getByRole("link", { name: "← Back" }).click();
  // Nothing is free: no way in from Today.
  await tabs(page).getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("-Rs 20,000");
  await expect(page.getByRole("link", { name: /^Use free money/ })).toHaveCount(0);
});

test("salary day: the leftover sent to a goal and a bill, the rest to the new cycle", async ({ page }) => {
  await signInFreshToToday(page);
  await addGoal(page, "10000");
  await page.getByRole("link", { name: "← Back" }).click();
  await addBill(page, "Rent", "30000", true);
  await tabs(page).getByRole("link", { name: "Today" }).click();
  await page.getByRole("link", { name: "Salary arrived" }).click();
  await page.getByLabel("Salary (LKR)").fill("250000");
  await page.getByRole("button", { name: "Next" }).click();
  for (const name of ["Rent", "Laptop"]) {
    await page.getByRole("region", { name }).getByRole("radio", { name: "Paid it" }).click();
  }
  await page.getByRole("button", { name: "Next" }).click();

  // Step 3: Rs 50,000 left; Rs 20,000 to savings, 10,000 to the goal, 5,000 to Rent, 15,000 on.
  await expect(page.getByTestId("leftover")).toHaveText("Rs 50,000");
  await page.getByLabel("To savings (LKR)").fill("20000");
  const pick = page.getByLabel("Send some to a goal, bill or pot");
  await pick.selectOption({ label: "Laptop (goal)" });
  await page.getByLabel("To Laptop (LKR)").fill("30001");
  await expect(page.getByText("More than the leftover: at most Rs 30,000 in all.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
  await page.getByLabel("To Laptop (LKR)").fill("10000");
  await pick.selectOption({ label: "Rent (bill)" });
  await page.getByLabel("To Rent (LKR)").fill("5000");
  await expect(page.getByTestId("leftover-to-cycle")).toHaveText("Rs 15,000");
  await page.getByRole("button", { name: "Next" }).click();

  // Step 4: Rent keeps its typed amount, with its part named.
  await expect(page.getByText("+ Rs 5,000 from the leftover, this cycle only.")).toBeVisible();
  for (const heading of ["Pots", "Next salary day", "Summary"]) {
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
  await expect(page.getByTestId("salary-day-goal-send")).toContainText("Sent to Laptop");
  const free = (await page.getByTestId("salary-day-free").textContent()) ?? "";
  await page.getByRole("button", { name: "Start new cycle" }).click();
  await expect(page.getByRole("status")).toContainText("New cycle started");
  await expect(page.getByTestId("free-money")).toHaveText(free);
  // Rs 10,000 moved at the end of last cycle, 10,000 of the leftover.
  await toSavings(page);
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 40,000");
  await expect(page.getByTestId("goal")).toContainText("Rs 20,000 of Rs 300,000");
  // Its share was worked out after the part sent: on plan, not Behind.
  await expect(page.getByTestId("goal")).toContainText(/a cycle · \d+ cycles? left/);
  await page.getByRole("link", { name: "← Back" }).click();
  // Every cycle keeps the typed Rs 30,000.
  await tabs(page).getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: "Every cycle" }).click();
  await expect(page.getByText("Rs 30,000 on the")).toBeVisible();
});

test("two currencies: a dollar share leaves the dollars the rupee bills need", async ({ page }, info) => {
  await signInFresh(page);
  await page.getByLabel("Spending currency").selectOption("LKR");
  await page.getByLabel("Salary currency").selectOption("USD");
  await page.getByLabel("Usual pay day").selectOption("25");
  await page.getByRole("button", { name: "Next" }).click();
  // Rs 10,000 and $300 held, Rs 300 a dollar; no bills, no pots.
  await page.getByLabel("Amount (LKR)").fill("10000");
  await page.getByLabel("Amount (USD)").fill("300");
  await page.getByLabel(/Counting rate/).fill("300");
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 100,000");

  // A dollar goal with a $250 share, then a rent of Rs 40,000: Rs 30,000 short, which needs $100.
  await toSavings(page);
  await page.getByRole("link", { name: "+ New goal" }).click();
  await page.getByLabel("What for").fill("Trip");
  await page.getByRole("radio", { name: "USD" }).click();
  await page.getByLabel("Target (USD)").fill("1000");
  await page.getByLabel("Set aside now (USD)").fill("250");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Trip goal saved");
  await page.getByRole("link", { name: "← Back" }).click();
  await addBill(page, "Rent", "40000");

  await page.getByRole("link", { name: /Trip \$0 of \$1,000/ }).click();
  await page.getByRole("link", { name: "Move", exact: true }).click();
  await expect(page.getByTestId("move-now")).toHaveText("$200");
  await expect(page.getByTestId("stays-to-move")).toHaveText("$50");
  await expect(page.getByLabel("Amount moved (USD)")).toHaveValue("200");
  await page.screenshot({ path: info.outputPath("move-dollars.png"), fullPage: true });
});
