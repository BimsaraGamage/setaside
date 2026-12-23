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
  await page.getByRole("link", { name: /Laptop Rs 0 of Rs 300,000/ }).click();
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

/** Money put in savings, then goals that hold it from the start (`startMinor`), with no share yet. */
async function savingsAndGoals(page: Page, putInMinor: number, goals: Record<string, number>) {
  const put = { id: crypto.randomUUID(), kind: "put_in", amountMinor: putInMinor };
  expect((await page.request.post("/api/savings-movements", { data: put })).ok()).toBe(true);
  for (const [name, startMinor] of Object.entries(goals)) {
    const goal = {
      id: crypto.randomUUID(),
      name,
      targetMinor: 20_000_000,
      byOn: "2999-01-01",
      startMinor,
    };
    expect((await page.request.post("/api/savings-goals", { data: goal })).ok()).toBe(true);
  }
}

/** Rs 20,000 more put in, held by the goals, then undone: a plain take-out can't make goals wrong now (SAB-134). */
async function goalsShowTooMuch(page: Page, heldMinor: number, goals: Record<string, number>) {
  const more = { id: crypto.randomUUID(), kind: "put_in", amountMinor: 2_000_000 };
  expect((await page.request.post("/api/savings-movements", { data: more })).ok()).toBe(true);
  await savingsAndGoals(page, heldMinor, goals);
  await page.reload();
  // Right: nothing says otherwise.
  await expect(page.getByTestId("free-money")).toBeVisible();
  await expect(page.getByTestId("today-goals-over")).toHaveCount(0);
  expect((await page.request.delete(`/api/savings-movements/${more.id}`)).ok()).toBe(true);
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
