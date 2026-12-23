import { expect, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: Day check (SAB-115, spec 10 › Past). An agent sends payments it saw with its key;
// Past › Day check shows each recorded or not; saving the spend turns the bank message to
// recorded; a row not recorded can be marked not needed and undone.

test("day check: events of a day, recorded or not", async ({ page }) => {
  await signInFreshToToday(page);
  const made = await page.request.post("/api/agent-keys", { data: { name: "Claude" } });
  const { key } = await made.json();
  const auth = { authorization: `Bearer ${key}` };
  const { today } = await (await page.request.get("/api/agent/choices", { headers: auth })).json();
  // The bus fare is already saved.
  await page.request.post("/api/agent/spends", {
    headers: auth,
    data: { id: crypto.randomUUID(), spentOn: today, spentAt: "10:05", amountMinor: 30_000, note: "Bus" },
  });
  const sent = await page.request.post("/api/agent/events", {
    headers: auth,
    data: {
      events: [
        {
          ref: "sms-1",
          kind: "Bank message",
          day: today,
          at: "09:10",
          title: "Card used at a shop",
          amountMinor: 125_000,
          currency: "LKR",
        },
        {
          ref: "purse-1",
          kind: "Purse",
          day: today,
          at: "10:00",
          title: "Bus fare",
          amountMinor: 30_000,
          currency: "LKR",
        },
        {
          ref: "purse-2",
          kind: "Purse",
          day: today,
          at: "11:30",
          title: "Tea at the station",
          amountMinor: 15_000,
          currency: "LKR",
        },
      ],
    },
  });
  expect(sent.status()).toBe(201);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Past" }).click();
  await page.getByTestId("day-check-link").click();
  // Back is as wide as its words, not the screen (SAB-145).
  const back = await page.getByRole("link", { name: "← Back" }).boundingBox();
  expect(back?.width).toBeLessThan(150);
  const summary = page.getByTestId("day-summary");
  await expect(summary).toContainText("2 not recorded");
  await expect(summary).toContainText("Today · 3 events · 1 recorded");
  const rows = page.getByTestId("day-event");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Not recorded");
  await expect(rows.nth(1)).toContainText("Recorded · Setaside: Bus");

  // The spend gets saved: the bank message is now recorded.
  await page.request.post("/api/agent/spends", {
    headers: auth,
    data: {
      id: crypto.randomUUID(),
      spentOn: today,
      spentAt: "09:12",
      amountMinor: 125_000,
      note: "Groceries",
    },
  });
  await page.reload();
  await expect(rows.nth(0)).toContainText("Recorded · Setaside: Groceries");
  await expect(summary).toContainText("1 not recorded");

  // Only the ones not recorded; mark it not needed; undo.
  await page.getByRole("button", { name: "Not recorded (1)" }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole("button", { name: "All" }).click();
  await rows.nth(2).getByRole("button", { name: "Not needed" }).click();
  await expect(summary).toContainText("All recorded");
  await rows.nth(2).getByRole("button", { name: "Undo" }).click();
  await expect(summary).toContainText("1 not recorded");

  // The day before: nothing yet.
  await page.getByRole("button", { name: "Day before" }).click();
  await expect(summary).toContainText("Nothing on this day");
  await expect(page.getByTestId("day-dot")).toHaveCount(7);
});
