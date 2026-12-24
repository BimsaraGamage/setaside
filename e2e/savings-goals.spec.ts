import { execFileSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { keepForOffline, signInFreshToToday } from "./helpers";

// Savings goals (ticket SAB-68, spec 5 and 10). A fresh demo user of its own: free money starts at Rs 90,000.

test("make a goal with its first share, see it on Today, Savings and the next cycle, stop and delete it", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const tabs = page.getByRole("navigation", { name: "Main" });
  await expect(page.getByTestId("free-money")).toHaveText("Rs 90,000");

  // Savings: Rs 50,000 put in, then a goal with Rs 20,000 of it already saved for it.
  await tabs.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /^Savings/ }).click();
  await page.getByRole("link", { name: "Put in" }).click();
  await page.getByLabel("Amount (LKR)").fill("50000");
  await page.getByRole("button", { name: "Put in" }).click();
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 50,000");

  await page.getByRole("link", { name: "+ New goal" }).click();
  await page.getByLabel("What for").fill("Trip to Japan");
  await page.getByLabel("Target (LKR)").fill("600000");
  await page.getByLabel("Already saved for it (LKR)").fill("60000");
  await expect(page.getByText("Only Rs 50,000 of your savings is in no goal.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByLabel("Already saved for it (LKR)").fill("20000");
  // The fair share is filled in; set aside Rs 10,000 now instead, and see the new allowance.
  const share = page.getByLabel("Set aside now (LKR)");
  await expect(share).not.toHaveValue("");
  await share.fill("10000");
  await expect(page.getByTestId("goal-after")).toContainText("You can spend today after this");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Trip to Japan goal saved");

  // Savings › Goals: progress, the by date and the status (less than the fair share: Behind).
  const goal = page.getByTestId("goal");
  await expect(goal).toContainText("Trip to Japan");
  await expect(goal).toContainText("Rs 20,000 of Rs 600,000");
  await expect(goal).toContainText("Behind:");

  // Today: the share is set aside, with the goal's progress as its note.
  await page.getByRole("link", { name: "← Back" }).click();
  await tabs.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 80,000");
  // Free before goals (SAB-137): the share still to move on top, and that it is not for spending.
  await expect(page.getByTestId("free-before-goals-amount")).toHaveText("Rs 90,000");
  await expect(page.getByTestId("free-before-goals")).toContainText(
    "Not to spend: goals still need Rs 10,000",
  );
  await expect(page.getByText("Rs 20,000 of Rs 600,000 · Savings")).toBeVisible();

  // Plan's next cycle counts the goal's next share under Savings.
  await tabs.getByRole("link", { name: "Plan" }).click();
  await expect(page.getByTestId("next-cycle-savings")).toBeVisible();
  await page.getByTestId("next-cycle-savings").locator("summary").click();
  await expect(page.getByTestId("next-cycle-savings")).toContainText("Trip to Japan");

  // The goal page: its share this cycle; stop and start again; delete (nothing moved yet) takes the share too.
  await tabs.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /^Savings/ }).click();
  await page.getByTestId("goal").click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 20,000 of Rs 600,000");
  await expect(page.getByTestId("goal-share")).toContainText("of Rs 10,000");
  await page.getByRole("button", { name: "Stop this goal" }).click();
  await expect(page.getByTestId("goal-status")).toContainText("Stopped");
  await page.getByRole("button", { name: "Start this goal again" }).click();
  await expect(page.getByTestId("goal-status")).toContainText("Behind:");
  await page.getByLabel("Target (LKR)").fill("500000");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 20,000 of Rs 500,000");
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("status")).toContainText("Trip to Japan deleted");
  await expect(page.getByTestId("goal")).toHaveCount(0);
  await page.getByRole("link", { name: "← Back" }).click();
  await tabs.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 90,000");
});

test("move a goal's share to savings: its progress grows and it can no longer be deleted", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const tabs = page.getByRole("navigation", { name: "Main" });
  await tabs.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /^Savings/ }).click();
  await page.getByRole("link", { name: "+ New goal" }).click();
  await page.getByLabel("What for").fill("Laptop");
  await page.getByLabel("Target (LKR)").fill("300000");
  await page.getByLabel("Set aside now (LKR)").fill("25000");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Laptop goal saved");

  // Plan: the share says which goal it is for, has no Bill/Savings switch and no Every cycle; Move it.
  await page.getByRole("link", { name: "← Back" }).click();
  await tabs.getByRole("link", { name: "Plan" }).click();
  await page.getByRole("link", { name: /Laptop [A-Z][a-z]{2} Rs 0 of Rs 300,000/ }).click();
  await expect(page.getByTestId("goal-share-note")).toContainText("This cycle's share of Laptop");
  await expect(page.getByRole("group", { name: "Kind" })).toHaveCount(0);
  await expect(page.getByText("Every cycle")).toHaveCount(0);
  await page.getByRole("link", { name: "Move", exact: true }).click();
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Laptop moved · finished");
  await page.getByRole("link", { name: "← Back" }).click();

  // Savings › the goal: Rs 25,000 of Rs 300,000, the share moved, no Delete any more.
  await tabs.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /^Savings/ }).click();
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 25,000");
  await page.getByTestId("goal").click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 25,000 of Rs 300,000");
  await expect(page.getByTestId("goal-share")).toContainText("Moved");
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);

  // Free money now, to see a goal spend leave it as it is (SAB-79).
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("link", { name: "← Back" }).click();
  await tabs.getByRole("link", { name: "Today" }).click();
  const freeBefore = (await page.getByTestId("free-money").textContent()) ?? "";
  // The share is moved: nothing goes to goals any more this cycle, so no Free before goals (SAB-137).
  await expect(page.getByTestId("free-before-goals")).toHaveCount(0);
  await tabs.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /^Savings/ }).click();
  await page.getByTestId("goal").click();

  // SAB-69: take Rs 5,000 out of savings from the goal: at most what is saved toward it.
  await page.getByRole("link", { name: "← Back" }).click();
  await page.getByRole("link", { name: "Take out" }).click();
  await page.getByLabel("Amount (LKR)").fill("30000");
  await page.getByRole("group", { name: "From a goal?" }).getByRole("button", { name: "Laptop" }).click();
  await expect(page.getByTestId("goal-take-out-note")).toContainText(
    "More than is saved toward it (Rs 25,000)",
  );
  await expect(page.getByRole("button", { name: "Take out", exact: true })).toBeDisabled();
  await page.getByLabel("Amount (LKR)").fill("5000");
  await expect(page.getByTestId("goal-take-out-note")).toContainText("The next salary day's share grows");
  await page.getByRole("button", { name: "Take out", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Rs 5,000 taken out of savings");
  await expect(page.getByText("From Laptop")).toBeVisible();
  await page.getByTestId("goal").click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 20,000 of Rs 300,000");
  await expect(page.getByTestId("goal-taken-out")).toHaveText("Rs 5,000 taken out of it");

  // Undo of the take-out puts it back toward the goal.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 25,000 of Rs 300,000");
  await expect(page.getByTestId("goal-taken-out")).toHaveCount(0);

  // SAB-79: spend from the goal: straight out of savings, at most what is left; free money stays.
  await page.getByRole("link", { name: "Spend from this goal" }).click();
  await expect(page.getByTestId("goal-spend-left")).toHaveText("Rs 25,000 left in this goal");
  await page.getByLabel("Amount (LKR)").fill("30000");
  await page.getByLabel("What for").fill("Deposit");
  await expect(page.getByTestId("goal-spend-too-much")).toContainText("Only Rs 25,000 left in this goal");
  await expect(page.getByRole("button", { name: "Spend from this goal" })).toBeDisabled();
  await page.getByLabel("Amount (LKR)").fill("8000");
  await page.getByRole("button", { name: "Spend from this goal" }).click();
  await expect(page.getByRole("status")).toContainText("Rs 8,000 spent from Laptop");
  // Still saved toward it: progress stays; Saved · Spent · Left and the spend in its list.
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 25,000 of Rs 300,000");
  await expect(page.getByTestId("goal-saved")).toContainText("Rs 25,000");
  await expect(page.getByTestId("goal-spent")).toContainText("Rs 8,000");
  await expect(page.getByTestId("goal-left")).toContainText("Rs 17,000");
  await expect(page.getByTestId("goal-out")).toContainText("Deposit");
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 17,000");
  await expect(page.getByTestId("goal")).toContainText("Rs 17,000 left");
  await expect(page.getByText("Spent from Laptop · Deposit")).toBeVisible();
  await page.getByRole("link", { name: "← Back" }).click();
  await tabs.getByRole("link", { name: "Today" }).click();
  await expect(page.getByTestId("free-money")).toHaveText(freeBefore);
});

// SAB-133: goals never show more than savings hold; one tap lowers one, with Undo.

/** Money put in savings, then goals that hold it from the start (`startMinor`), with no share yet; their ids. */
async function savingsAndGoals(page: Page, putInMinor: number, goals: Record<string, number>) {
  const put = { id: crypto.randomUUID(), kind: "put_in", amountMinor: putInMinor };
  expect((await page.request.post("/api/savings-movements", { data: put })).ok()).toBe(true);
  const ids: Record<string, string> = {};
  for (const [name, startMinor] of Object.entries(goals)) {
    const id = crypto.randomUUID();
    const goal = { id, name, targetMinor: 20_000_000, byOn: "2999-01-01", startMinor };
    expect((await page.request.post("/api/savings-goals", { data: goal })).ok()).toBe(true);
    ids[name] = id;
  }
  return ids;
}

/** Goals saved too high before the app asked first: nothing in it makes one now (SAB-135), so the local database does. */
async function goalsShowTooMuch(page: Page, heldMinor: number, goals: Record<string, number>) {
  const none = Object.fromEntries(Object.keys(goals).map((name) => [name, 0]));
  const ids = await savingsAndGoals(page, heldMinor, none);
  await page.reload();
  // Right: nothing says otherwise.
  await expect(page.getByTestId("free-money")).toBeVisible();
  await expect(page.getByTestId("today-goals-over")).toHaveCount(0);
  const sql = Object.entries(goals).map(
    ([name, minor]) => `update savings_goal set start_minor = ${minor} where id = '${ids[name]}'`,
  );
  // The app may be writing to the same local database at that moment: then try again.
  for (let tries = 1; ; tries++) {
    try {
      execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", "--command", sql.join("; ")]);
      break;
    } catch (e) {
      if (tries === 5 || !String(e).includes("SQLITE_BUSY")) throw e;
    }
  }
  await page.goto("/#Savings");
  await page.reload();
}

test("a goal that shows more than savings hold says so; one tap lowers it, with Undo", async ({ page }) => {
  await signInFreshToToday(page);
  await goalsShowTooMuch(page, 5_000_000, { Laptop: 7_000_000 });
  // Savings says it too, with the same button.
  await expect(page.getByTestId("goals-over")).toContainText(
    "Savings hold only Rs 50,000. Laptop shows Rs 20,000 that is not there.",
  );
  await expect(page.getByRole("button", { name: "Set Laptop to Rs 50,000" })).toBeVisible();

  // Today's line opens the goal; its next share is shown before the tap.
  await page.goto("/#Today");
  await expect(page.getByTestId("today-goals-over")).toContainText(
    "Laptop shows Rs 20,000 that is not in savings",
  );
  await page.getByTestId("today-goals-over").click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 70,000 of Rs 200,000");
  await expect(page.getByTestId("goals-over")).toContainText(
    "Savings hold only Rs 50,000. This goal shows Rs 20,000 that is not there.",
  );
  await expect(page.getByTestId("goals-over-share")).toContainText("Its next share");
  await page.getByRole("button", { name: "Set Laptop to Rs 50,000" }).click();
  await expect(page.getByRole("status")).toContainText("Laptop lowered by Rs 20,000");
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 50,000 of Rs 200,000");
  await expect(page.getByTestId("goals-over")).toHaveCount(0);
  await expect(page.getByTestId("goal-out")).toContainText("Rs 20,000 no longer in savings");
  await expect(page.getByTestId("goal-left")).toContainText("Rs 50,000");

  // Undo puts the goal, and the warning, back.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("goal-progress")).toHaveText("Rs 70,000 of Rs 200,000");
  await expect(page.getByTestId("goals-over")).toBeVisible();
  await expect(page.getByTestId("goal-out")).toHaveCount(0);
});

test("several goals that show too much: one button each in Savings, until they are right", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await goalsShowTooMuch(page, 5_000_000, { Laptop: 5_500_000, Trip: 1_500_000 });
  const over = page.getByTestId("goals-over");
  await expect(over).toContainText("Your goals show Rs 20,000 more than your savings, which hold Rs 50,000.");
  await expect(over.getByRole("button")).toHaveText(["Set Laptop to Rs 35,000", "Set Trip to Rs 0"]);
  await over.getByRole("button", { name: "Set Trip to Rs 0" }).click();
  await expect(over).toContainText("Laptop shows Rs 5,000 that is not there");
  await over.getByRole("button", { name: "Set Laptop to Rs 50,000" }).click();
  await expect(over).toHaveCount(0);
  await page.goto("/#Today");
  await expect(page.getByTestId("free-money")).toBeVisible();
  await expect(page.getByTestId("today-goals-over")).toHaveCount(0);
});

// SAB-134: money out of savings asks which goal it comes from, past what is in no goal.

test("take out past what is in no goal: pick the goal, it goes down by the rest; one Undo", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await savingsAndGoals(page, 12_000_000, { Laptop: 7_000_000, Trip: 2_000_000 });
  await page.goto("/#SavingsMove/take_out");
  await page.reload();
  const amount = page.getByLabel("Amount (LKR)");
  const save = page.getByRole("button", { name: "Take out", exact: true });
  const which = page.getByRole("group", { name: "Which goal?" });

  // Up to what is in no goal (Rs 30,000): no question, "Not from a goal" as before.
  await amount.fill("30000");
  await expect(which).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Not from a goal" })).toBeVisible();
  await expect(save).toBeEnabled();

  // Past it: both goals have the other Rs 20,000, so it waits for a pick.
  await amount.fill("50000");
  await expect(which).toContainText("Savings Rs 120,000 · Rs 30,000 in no goal");
  await expect(which).toContainText("Rs 20,000 of this is a goal's money.");
  await expect(which.getByRole("button")).toHaveText(["Laptop", "Trip"]);
  await expect(save).toBeDisabled();

  // Only the Laptop has the other Rs 50,000: picked already.
  await amount.fill("80000");
  await expect(which.getByRole("button", { name: "Laptop" })).toHaveAttribute("aria-pressed", "true");
  await expect(save).toBeEnabled();

  // No single goal has it: two goes, with the most one can take.
  await amount.fill("110000");
  await expect(which).toContainText("Take it out in two goes: at most Rs 100,000 in one.");
  await expect(save).toBeDisabled();

  await amount.fill("50000");
  await which.getByRole("button", { name: "Laptop" }).click();
  await expect(which).toContainText("Laptop Rs 70,000 → Rs 50,000.");
  await save.click();
  await expect(page.getByRole("status")).toContainText("Rs 50,000 taken out of savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 70,000");
  await expect(page.getByText("Rs 20,000 from Laptop")).toBeVisible();
  await expect(page.getByTestId("goals-over")).toHaveCount(0);
  await expect(page.getByTestId("goal").filter({ hasText: "Laptop" })).toContainText("Rs 50,000 of");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 120,000");
  await expect(page.getByTestId("goal").filter({ hasText: "Laptop" })).toContainText("Rs 70,000 of");

  // On the goal's page it reads as a take-out.
  await page.goto("/#SavingsMove/take_out");
  await amount.fill("50000");
  await which.getByRole("button", { name: "Laptop" }).click();
  await save.click();
  await page.getByTestId("goal").filter({ hasText: "Laptop" }).click();
  await expect(page.getByTestId("goal-out")).toContainText("Taken out");
  await expect(page.getByTestId("goal-total-taken-out")).toContainText("Rs 20,000");
  await expect(page.getByTestId("goal-lowered")).toHaveCount(0);
});

test("a prepayment and Pay extra ask which goal too; Already saved stays in no goal", async ({ page }) => {
  await signInFreshToToday(page);
  await savingsAndGoals(page, 10_000_000, { Laptop: 7_000_000 });
  const plan = {
    id: crypto.randomUUID(),
    commitmentId: crypto.randomUUID(),
    name: "Phone",
    priceMinor: 12_000_000,
    paymentCount: 12,
    paymentMinor: 1_000_000,
    firstPaymentOn: "2999-01-01",
  };
  expect((await page.request.post("/api/plans", { data: plan })).ok()).toBe(true);
  const which = page.getByRole("group", { name: "Which goal?" });

  await page.goto("/#SavingsMove/take_out");
  await page.reload();
  await page.getByRole("button", { name: "Yes, pay back" }).click();
  await page.getByLabel("Amount (LKR)").fill("40000");
  await page.getByLabel("What for").fill("Gym");
  await page.getByLabel("Pay back each cycle (LKR)").fill("10000");
  await expect(which).toContainText("Laptop Rs 70,000 → Rs 60,000.");
  await page.getByRole("button", { name: "Take out", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Gym prepayment saved");
  await expect(page.getByText("Rs 10,000 from Laptop")).toBeVisible();

  await page.goto(`/#Instalments/${plan.id}`);
  await page.getByLabel("Amount (LKR)").fill("15000");
  await expect(which).toHaveCount(0);
  await page.getByRole("button", { name: "From savings" }).click();
  await expect(which).toContainText("This is a goal's money.");
  await expect(which).toContainText("Laptop Rs 60,000 → Rs 45,000.");
  await page.getByRole("button", { name: "Pay extra" }).last().click();
  await expect(page.getByRole("status")).toContainText("Paid extra on Phone");

  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 45,000");
  await expect(page.getByTestId("goals-over")).toHaveCount(0);
  await page.getByRole("link", { name: "+ New goal" }).click();
  await page.getByLabel("What for").fill("Trip");
  await page.getByLabel("Target (LKR)").fill("100000");
  await page.getByLabel("Already saved for it (LKR)").fill("5000");
  await expect(page.getByTestId("goal-start-problem")).toHaveText(
    "Only Rs 0 of your savings is in no goal. (Laptop holds Rs 45,000)",
  );
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
});

test("Tell it: a take-out that is a goal's money goes to Take out, where the goal is picked", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await savingsAndGoals(page, 10_000_000, { Laptop: 7_000_000 });
  await page.reload();
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const box = tell.getByLabel("What happened");
  const card = tell.getByLabel("Take out of savings");
  await box.fill("took 40000 from savings");
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(card).toContainText("Part of this is a goal's money. Tap Change to pick the goal.");
  await expect(card.getByRole("button", { name: "Save" })).toHaveCount(0);
  await card.getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("heading", { name: "Take out of savings" })).toBeVisible();
});

test.describe("offline", () => {
  test.use({ serviceWorkers: "allow" });

  test("a share moved offline, not sent yet, never makes its goal look wrong", async ({ page, context }) => {
    await signInFreshToToday(page);
    const share = { id: crypto.randomUUID(), plannedMinor: 1_000_000 };
    const goal = {
      id: crypto.randomUUID(),
      name: "Laptop",
      targetMinor: 20_000_000,
      byOn: "2999-01-01",
      share,
    };
    expect((await page.request.post("/api/savings-goals", { data: goal })).ok()).toBe(true);
    await keepForOffline(page);
    await page.goto(`/#Pay/${share.id}`);
    await expect(page.getByRole("button", { name: "Move", exact: true })).toBeVisible();
    await context.setOffline(true);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("saved on this phone");
    await page.goto(`/#Goal/${goal.id}`);
    await expect(page.getByTestId("goal-progress")).toHaveText("Rs 10,000 of Rs 200,000");
    await expect(page.getByTestId("goals-over")).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByTestId("offline")).toHaveCount(0);
    await expect(page.getByTestId("goal-progress")).toHaveText("Rs 10,000 of Rs 200,000");
    await expect(page.getByTestId("goals-over")).toHaveCount(0);
  });
});

// SAB-135: an undo, an edit or a delete that goals count on asks first.

/** What is already saved for a goal, changed as its page does. */
async function holdsNow(page: Page, id: string | undefined, startMinor: number) {
  const res = await page.request.patch(`/api/savings-goals/${id}`, { data: { startMinor } });
  expect(res.ok()).toBe(true);
}
const goalRow = (page: Page, name: string) => page.getByTestId("goal").filter({ hasText: name });

test("Undo of a Put in a goal counts on asks first: keep it, or lower the goal", async ({ page }) => {
  await signInFreshToToday(page);
  const { Laptop } = await savingsAndGoals(page, 5_000_000, { Laptop: 5_000_000 });
  const putIn = async () => {
    await page.goto("/#SavingsMove/put_in");
    await page.reload();
    await page.getByLabel("Amount (LKR)").fill("20000");
    await page.getByRole("button", { name: "Put in" }).click();
    await expect(page.getByRole("status")).toContainText("Rs 20,000 put in savings");
  };
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const ask = page.getByRole("dialog", { name: "Undo this Put in?" });

  // No goal counts on it: one tap, as before.
  await putIn();
  await undo.click();
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 50,000");
  await expect(ask).toHaveCount(0);

  // The Laptop took half of it: "Keep it" changes nothing, and says nothing.
  await putIn();
  await holdsNow(page, Laptop, 6_000_000);
  await undo.click();
  await expect(ask).toContainText("Rs 10,000 of it is counted in Laptop.");
  await ask.getByRole("button", { name: "Keep it" }).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 70,000");

  // Yes: the money goes and the goal with it, by just that.
  await putIn();
  await holdsNow(page, Laptop, 8_500_000);
  await undo.click();
  await ask.getByRole("button", { name: "Undo, and Laptop goes to Rs 70,000" }).click();
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 70,000");
  await expect(goalRow(page, "Laptop")).toContainText("Rs 70,000 of");
  await expect(page.getByTestId("goals-over")).toHaveCount(0);
});

test("changing and deleting an income goals count on: which goal, several, and one Undo", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const income = {
    id: crypto.randomUUID(),
    kind: "extra",
    amountMinor: 4_000_000,
    toSavingsMinor: 4_000_000,
  };
  expect((await page.request.post("/api/incomes", { data: income })).ok()).toBe(true);
  const { Trip } = await savingsAndGoals(page, 2_000_000, { Laptop: 3_000_000, Trip: 3_000_000 });

  // An edit: no goal has all of it, so both are named; "Keep it" stays on the form with no error.
  await page.goto(`/#AddIncome/edit/${income.id}`);
  await page.reload();
  await page.getByLabel("To savings (LKR)").fill("0");
  const save = page.getByRole("button", { name: "Save change" });
  await save.click();
  const change = page.getByRole("dialog", { name: "Save this change?" });
  await expect(change).toContainText("Rs 40,000 of it is counted in your goals.");
  await expect(change).toContainText("Rs 30,000 → Rs 0");
  await expect(change).toContainText("Rs 30,000 → Rs 20,000");
  await page.keyboard.press("Escape");
  await expect(change).toHaveCount(0);
  await expect(save).toBeEnabled();
  await expect(page.getByText("Not saved.")).toHaveCount(0);

  // Less of it: either goal has it, so it waits for a pick.
  await page.getByLabel("To savings (LKR)").fill("25000");
  await save.click();
  await expect(change).toContainText("Rs 15,000 of it is counted in a goal. Which one goes down?");
  await expect(change.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await change.getByRole("button", { name: "Trip" }).click();
  await change.getByRole("button", { name: "Save, and Trip goes to Rs 15,000" }).click();
  await expect(page.getByRole("status")).toContainText("Income changed");

  // One Undo puts the income and the goal back.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  const row = page.getByTestId("income").filter({ hasText: "Extra income" });
  await expect(row).toContainText("all to savings");
  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 60,000");
  await expect(goalRow(page, "Trip")).toContainText("Rs 30,000 of");

  // A delete, with only the Laptop big enough.
  await holdsNow(page, Trip, 0);
  await page.goto("/#Incomes");
  await page.reload();
  await row.click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const gone = page.getByRole("dialog", { name: "Delete this income?" });
  await gone.getByRole("button", { name: "Delete, and Laptop goes to Rs 20,000" }).click();
  await expect(page.getByRole("status")).toContainText("Income deleted");
  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 20,000");
  await expect(goalRow(page, "Laptop")).toContainText("Rs 20,000 of");
  await expect(page.getByTestId("goals-over")).toHaveCount(0);
});

test("deleting a savings set-aside whose move a goal counts on asks first", async ({ page }) => {
  await signInFreshToToday(page);
  const c = { id: crypto.randomUUID(), kind: "savings", name: "Rainy day", plannedMinor: 1_000_000 };
  const dueOn = new Date().toLocaleDateString("sv");
  expect((await page.request.post("/api/commitments", { data: { ...c, dueOn } })).ok()).toBe(true);
  const move = { id: crypto.randomUUID(), amountMinor: 1_000_000, paidOn: dueOn };
  expect((await page.request.post(`/api/commitments/${c.id}/payments`, { data: move })).ok()).toBe(true);
  await savingsAndGoals(page, 5_000_000, { Laptop: 6_000_000 });
  await page.goto(`/#Commitment/${c.id}`);
  await page.reload();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Delete Rainy day?" });
  await expect(ask).toContainText("Rs 10,000 of it is counted in Laptop.");
  await ask.getByRole("button", { name: "Delete, and Laptop goes to Rs 50,000" }).click();
  await expect(page.getByRole("status")).toContainText("Commitment deleted");
  // Undo: the set-aside, its move and the goal are back.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 60,000");
  await expect(goalRow(page, "Laptop")).toContainText("Rs 60,000 of");
});

// SAB-138: a dollar change and Undo salary day ask too; money spent from its goal is undone there first.

test("a goal's share moved and spent since: deleting the move opens the goal, where the spend goes first", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const share = { id: crypto.randomUUID(), plannedMinor: 2_000_000 };
  const goal = {
    id: crypto.randomUUID(),
    name: "Laptop",
    targetMinor: 20_000_000,
    byOn: "2999-01-01",
    share,
  };
  expect((await page.request.post("/api/savings-goals", { data: goal })).ok()).toBe(true);
  const today = new Date().toLocaleDateString("sv");
  const move = { id: crypto.randomUUID(), amountMinor: 2_000_000, paidOn: today };
  expect((await page.request.post(`/api/commitments/${share.id}/payments`, { data: move })).ok()).toBe(true);
  const spend = {
    id: crypto.randomUUID(),
    kind: "goal_spend",
    goalId: goal.id,
    amountMinor: 1_500_000,
    note: "Deposit",
  };
  expect((await page.request.post("/api/savings-movements", { data: spend })).ok()).toBe(true);

  // Refused, with the way out; "Close" stays on the move with no error.
  await page.goto(`/#Payment/${move.id}`);
  await page.reload();
  const del = page.getByRole("button", { name: "Delete", exact: true });
  await del.click();
  const sheet = page.getByRole("dialog", { name: "Delete this move?" });
  await expect(sheet).toContainText(
    "Rs 15,000 of this was already spent from Laptop. Undo that spend first.",
  );
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(del).toBeEnabled();
  await expect(page.getByText("Not saved.")).toHaveCount(0);

  // The goal's page: the spend is there, and goes with a tap; its Undo puts it back.
  await del.click();
  await sheet.getByRole("link", { name: "Open Laptop" }).click();
  await expect(sheet).toHaveCount(0);
  const out = page.getByTestId("goal-out").filter({ hasText: "Rs 15,000" });
  await expect(out).toHaveAttribute("aria-expanded", "false");
  await out.click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Spend removed");
  await expect(out).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(out).toHaveCount(1);
  await out.click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(out).toHaveCount(0);

  // Now the move goes, in one tap.
  await page.goto(`/#Payment/${move.id}`);
  await del.click();
  await expect(page.getByRole("status")).toContainText("Payment deleted");
  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 0");
  await expect(goalRow(page, "Laptop")).toContainText("Rs 0 of");
  await expect(page.getByTestId("goals-over")).toHaveCount(0);
});

test("Undo salary day asks when a goal counts on the leftover saved that day", async ({ page }) => {
  await signInFreshToToday(page);
  const { Laptop } = await savingsAndGoals(page, 1_000_000, { Laptop: 1_000_000 });
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv");
  const salaryDay = {
    cycleId: crypto.randomUUID(),
    incomeId: crypto.randomUUID(),
    salaryMinor: 20_000_000,
    receivedOn: day(0),
    expectedSalaryOn: day(30),
    commitments: [],
    pots: [],
    goalSends: [],
    close: {
      closeId: crypto.randomUUID(),
      leftoverIncomeId: crypto.randomUUID(),
      salaryCloseId: crypto.randomUUID(),
      salaryLeftoverIncomeId: crypto.randomUUID(),
      unpaid: [],
      inHandMinor: null,
      toSavingsMinor: 3_000_000,
      overspend: null,
    },
  };
  expect((await page.request.post("/api/salary-day", { data: salaryDay })).ok()).toBe(true);
  await holdsNow(page, Laptop, 3_500_000);
  await page.goto("/#Plan");
  await page.reload();
  const thisCycle = page.getByRole("region", { name: "This cycle" });
  const undo = thisCycle.getByRole("button", { name: "Undo salary day" });
  await undo.click();
  await undo.click();
  const ask = page.getByRole("dialog", { name: "Undo salary day?" });
  await expect(ask).toContainText("Rs 25,000 of it is counted in Laptop.");
  await ask.getByRole("button", { name: "Keep it" }).click();
  await expect(ask).toHaveCount(0);
  await expect(thisCycle.getByTestId("salary-amount")).toHaveText("Rs 200,000");
  await expect(page.getByRole("status")).toHaveCount(0);

  await undo.click();
  await undo.click();
  await ask.getByRole("button", { name: "Undo, and Laptop goes to Rs 10,000" }).click();
  await expect(page.getByRole("status")).toContainText("Salary day undone");
  await expect(thisCycle.getByTestId("salary-amount")).toHaveCount(0);
  await page.goto("/#Savings");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 10,000");
  await expect(page.getByTestId("goals-over")).toHaveCount(0);
});

// SAB-136: savings the places do not hold.

async function setPlace(page: Page, name: string, holds: string) {
  await page.goto("/#Place");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("It holds now (LKR)").fill(holds);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText(`${name} added`);
}

test("savings the places do not hold: said on both screens, lowered from a goal, not into free money, Undo", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await savingsAndGoals(page, 12_000_000, { Laptop: 7_000_000, Trip: 2_000_000 });
  await page.reload();
  const missing = page.getByTestId("savings-missing-LKR");

  // Free money Rs 90,000 and savings Rs 120,000. Rs 90,000 missing could all be spends not entered.
  await setPlace(page, "Bank", "120,000");
  await expect(page.getByTestId("places-difference-LKR")).toContainText("Rs 90,000 less than the app counts");
  await expect(missing).toHaveCount(0);

  // Rs 50,000 less: that much is savings. Where my money is leads to the place to check.
  await page.getByRole("link", { name: /Bank/ }).click();
  await page.getByLabel("It holds now (LKR)").fill("70000");
  await page.getByRole("button", { name: "Set balance" }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 70,000");
  await page.goto("/#Places");
  await expect(missing).toContainText("Rs 50,000 of your Rs 120,000 savings is not in your places.");
  await expect(missing).toContainText("Your place's balance was set");
  // Only the card says what is missing from savings: the count below can also hold an overspend.
  await expect(page.getByTestId("places-cover-LKR")).toContainText("is Rs 50,000 short once savings count");
  await expect(page.getByText(/of savings is not in your places/)).toHaveCount(0);
  await missing.getByRole("link", { name: "Check Bank" }).click();
  await expect(page.getByTestId("place-balance")).toHaveText("Rs 70,000");

  // Savings says it too; Rs 20,000 of it is a goal's, so it waits for a pick.
  await page.goto("/#Savings");
  const lower = missing.getByRole("button", { name: "Lower savings by Rs 50,000" });
  await expect(lower).toBeDisabled();
  await missing.getByRole("button", { name: "Laptop" }).click();
  await expect(missing).toContainText("Laptop Rs 70,000 → Rs 50,000.");
  await lower.click();
  await expect(page.getByRole("status")).toContainText("Savings lowered by Rs 50,000");
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 70,000");
  await expect(missing).toHaveCount(0);
  await expect(page.getByText("No longer in savings")).toBeVisible();
  await expect(page.getByText("Rs 20,000 from Laptop")).toBeVisible();

  // Undo puts both back, and the warning.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 120,000");
  await expect(page.getByTestId("goal").filter({ hasText: "Laptop" })).toContainText("Rs 70,000 of");
  await expect(missing).toBeVisible();

  // Gone, not free: free money stays; the goal says it is no longer in savings, not taken out.
  await missing.getByRole("button", { name: "Laptop" }).click();
  await lower.click();
  await expect(missing).toHaveCount(0);
  await page.getByTestId("goal").filter({ hasText: "Laptop" }).click();
  await expect(page.getByTestId("goal-out")).toContainText("Rs 20,000 no longer in savings");
  await expect(page.getByTestId("goal-taken-out")).toHaveCount(0);
  await page.goto("/#Today");
  await expect(page.getByTestId("free-money")).toHaveText("Rs 90,000");
});

test("savings missing past what one goal has: lowered in two goes; Check my places from Savings", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await savingsAndGoals(page, 12_000_000, { Laptop: 7_000_000, Trip: 5_000_000 });
  await page.reload();
  await setPlace(page, "Bank", "20,000");
  await page.goto("/#Savings");
  const missing = page.getByTestId("savings-missing-LKR");
  await expect(missing).toContainText("Rs 100,000 of your Rs 120,000 savings is not in your places.");
  // Only the Laptop has Rs 70,000: picked already.
  await missing.getByRole("button", { name: "Lower savings by Rs 70,000" }).click();
  await expect(missing).toContainText("Rs 30,000 of your Rs 50,000 savings is not in your places.");
  await missing.getByRole("button", { name: "Lower savings by Rs 30,000" }).click();
  await expect(missing).toHaveCount(0);
  await expect(page.getByTestId("savings-total")).toHaveText("Rs 20,000");
  await page.getByRole("button", { name: "Undo" }).click();
  await missing.getByRole("link", { name: "Check my places" }).click();
  await expect(page.getByRole("heading", { name: "Where my money is" })).toBeVisible();
});

test("a goal's envelope: 99% until all of it is there, Behind on a slip under it", async ({ page }) => {
  await signInFreshToToday(page);
  const put = { id: crypto.randomUUID(), kind: "put_in", amountMinor: 10_000_000 };
  expect((await page.request.post("/api/savings-movements", { data: put })).ok()).toBe(true);
  const add = async (name: string, startMinor: number, share?: number) => {
    const goal = {
      id: crypto.randomUUID(),
      name,
      targetMinor: 3_000_000,
      byOn: "2999-07-01",
      startMinor,
      ...(share ? { share: { id: crypto.randomUUID(), plannedMinor: share } } : {}),
    };
    expect((await page.request.post("/api/savings-goals", { data: goal })).ok()).toBe(true);
  };
  await add("Dentist", 3_000_000);
  await add("Laptop", 2_999_900);
  await add("Bicycle", 600_000, 100);
  await page.goto("/#Savings");
  await page.reload();
  await expect(page.getByRole("meter", { name: "Dentist saved" })).toHaveText("100%");
  await expect(page.getByRole("meter", { name: "Laptop saved" })).toHaveText("99%");
  const bicycle = page.getByTestId("goal").filter({ hasText: "Bicycle" });
  await expect(bicycle.getByRole("link")).toContainText("By 1 Jul 2999");
  await expect(bicycle.getByRole("link")).not.toContainText("Behind");
  await expect(bicycle).toContainText("Behind:");
});
