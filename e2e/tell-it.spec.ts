import { expect, type Locator, type Page, test } from "@playwright/test";
import { addPlaces, signInFreshToToday, signInToToday } from "./helpers";

// Journey: Tell it (SAB-120/121). A sentence in plain words becomes a card to confirm;
// Save saves it like the spend sheet, Change opens the sheet filled in, and what it
// can't do says where to go. Notes are unique per run (one demo user, two browsers).

test("tell it in plain words: one line, two lines, change, and what it can't do", async ({ page }) => {
  // Letters only: a second number in a line makes it one the rules leave to the backup reader.
  const tag = Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    "",
  );
  await signInToToday(page);

  // From the spend sheet.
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
  // SAB-127: what it can't do is sent to be fixed by itself.
  await expect(tell).toContainText("Sent to be fixed");
});

// SAB-123: a bank message pasted into Tell it. An ATM one is Move money from the bank into the purse,
// the odd rupees a bank fee. Made-up bank and account; a fresh demo user so the places are its own.
test("tell it a pasted ATM message: move money into the purse and the fee as a spend", async ({ page }) => {
  await signInFreshToToday(page);
  await addPlaces(page, [
    ["Lotus Bank", "50,000"],
    ["Purse", "2,000"],
  ]);

  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  await tell
    .getByLabel("What happened")
    .fill(
      "Dear Sir/Madam, Your A/C 123-4567****01 has been debited by Rs. 5005.00 (ATM @10:15) from Lotus Bank account",
    );
  await tell.getByRole("button", { name: "Read it" }).click();
  const move = tell.getByLabel("Move money");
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

// SAB-201: a pasted phone reload names what it was for; Change opens the form with the message's own time.
test("tell it a pasted phone reload: Change keeps its note and its time", async ({ page }) => {
  await signInFreshToToday(page);
  const [, month, day] = new Date().toLocaleDateString("sv").split("-");
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  await tell
    .getByLabel("What happened")
    .fill(
      `Yr A/C **1234 Debited  Rs. 1,250.00:[EZ/MOBITEL RELOAD-0110000000] on ${day}-${month} 00:01:00\nAs of available bal :Rs. 20,000.00 -0110000000`,
    );
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByLabel("Spend · Free money")).toContainText("Mobitel Reload");
  await tell.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByTestId("sheet-amount")).toHaveText("Rs 1,250");
  await expect(sheet.getByLabel("Note")).toHaveValue("Mobitel Reload");
  await expect(sheet.getByLabel("Time")).toHaveValue("00:01");
});

// SAB-127: a pot in plain words. A new pot, then more for it this cycle; the usual amount stays.
test("tell it a pot: a new one, then add to it this cycle", async ({ page }) => {
  await signInFreshToToday(page);
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const say = async (text: string) => {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
    await tell.getByLabel("What happened").fill(text);
    await tell.getByRole("button", { name: "Read it" }).click();
  };

  await say("set aside 4,000 for fuel this month");
  const made = tell.getByLabel("New pot · Fuel");
  await expect(made).toContainText("Rs 4,000 this cycle");
  await made.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Fuel pot saved");
  await expect(tell).toBeHidden();

  await say("add 1000 to fuel");
  const more = tell.getByLabel("Pot · Fuel");
  await expect(more).toContainText("Was Rs 4,000, now Rs 5,000");
  await more.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText("Pot changed");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Plan" }).click();
  await expect(page.getByTestId("pot").filter({ hasText: "Fuel" })).toContainText(
    "Rs 5,000 left of Rs 5,000",
  );
});

// SAB-182/184: two things in one line are a card each; "change ... to ..." finds the spend and changes only
// its amount, with the amount it was on the card.
test("tell it two spends in one line, then a new amount for one", async ({ page }) => {
  await signInFreshToToday(page);
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const say = async (text: string) => {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
    await tell.getByLabel("What happened").fill(text);
    await tell.getByRole("button", { name: "Read it" }).click();
  };

  await say("add bus money 60 for north bus and 680 for hill bus to setaside");
  await expect(tell.getByText("Rs 60", { exact: true })).toBeVisible();
  await expect(tell.getByText("Rs 680", { exact: true })).toBeVisible();
  await tell.getByRole("button", { name: "Save" }).first().click();
  // Enabled ones only: while it saves the list refreshes and the disabled buttons come and go.
  await expect(tell.getByRole("button", { name: "Save", disabled: false })).toHaveCount(1);
  await tell.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();

  await say("change hill bus to 700");
  const card = tell.getByLabel(/^Change · .*hill bus/i);
  await expect(card).toContainText("Rs 700");
  await expect(card).toContainText("Was Rs 680");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();

  await page.goto("/#Spends");
  await expect(page.getByText(/hill bus/i).first()).toBeVisible();
  await expect(page.locator("main")).toContainText("700");
  await expect(page.locator("main")).not.toContainText("680");
});

// SAB-183: borrowed with the day to give it back, then paid back in the same plain words.
test("tell it money borrowed with a due day, then that it is paid back", async ({ page }) => {
  await signInFreshToToday(page);
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const say = async (text: string) => {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
    await tell.getByLabel("What happened").fill(text);
    await tell.getByRole("button", { name: "Read it" }).click();
  };

  await say("i borrow 5000 from Felix today is deadline to purse");
  const borrowed = tell.getByLabel("Borrowed from Felix");
  await expect(borrowed).toContainText("Rs 5,000");
  await expect(borrowed).toContainText("Pay back today");
  await borrowed.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();

  await say("i paid back Felix");
  const back = tell.getByLabel("Pay back · Felix");
  await expect(back).toContainText("Rs 5,000 ?");
  await back.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();

  // Paid: nothing is left to pay back, so the same words now point to People.
  await say("i paid back Felix");
  await expect(tell.getByRole("link", { name: "Open People" })).toBeVisible();
});

// SAB-191: a spend that is in already is said before Save, so it is not counted twice. Made-up shop and card.
test("tell it a spend that is in already: it says which, skips it, and can still add it", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const say = async (text: string) => {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
    await tell.getByLabel("What happened").fill(text);
    await tell.getByRole("button", { name: "Read it" }).click();
  };
  const onToday = page.getByRole("button", { name: "Tea Hut Rs 450" });
  const day = new Date().toLocaleDateString("en-GB");
  const message = `Purchase at TEA HUT for LKR 450.00 on ${day} 10:15 approved on card ending #1234`;

  await say(message);
  await expect(tell.getByLabel("Spend · Free money")).toContainText("Rs 450");
  await expect(tell).not.toContainText("Looks recorded already");
  await tell.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  await expect(onToday).toHaveCount(1);

  // The same message pasted again: named, and Skip it saves nothing.
  await say(message);
  await expect(tell).toContainText("Looks recorded already: Tea Hut, Rs 450, today 10:15.");
  // Pictures for the pull request, only when asked for: without the toast of the first save over the card.
  if (process.env.SHOTS) {
    await expect(page.getByText("Spend saved")).toBeHidden({ timeout: 20_000 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: `${process.env.SHOTS}/in-already-${colorScheme}.png` });
    }
  }
  await tell.getByRole("button", { name: "Skip it" }).click();
  await expect(tell).toBeHidden();
  await expect(onToday).toHaveCount(1);

  // Said in his own words, beside a new one: no Save both. A second tea is real, so it can be added.
  await say("tea hut 450\nbread 180");
  await expect(tell.getByText("Looks recorded already")).toHaveCount(1);
  await expect(tell.getByRole("button", { name: "Save both" })).toHaveCount(0);
  await tell.getByRole("button", { name: "Save", exact: true }).click();
  await tell.getByRole("button", { name: "Add it again" }).click();
  await expect(tell).toBeHidden();
  await expect(onToday).toHaveCount(2);

  // Two equal fares said at once are two fares, also after the first one is saved.
  await say("bus 50\nbus 50");
  await expect(tell.getByRole("button", { name: "Save both" })).toBeVisible();
  await tell.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(tell.getByRole("button", { name: "Save", exact: true })).toHaveCount(1);
  await expect(tell).not.toContainText("Looks recorded already");
});

// SAB-194: the same for a loan, money got back and extra income. Made-up people.
test("tell it a loan or money that came in twice: it says which, skips it, and can still add it", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const say = async (text: string) => {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
    await tell.getByLabel("What happened").fill(text);
    await tell.getByRole("button", { name: "Read it" }).click();
  };
  const entries = async () => {
    const now = await (await page.request.get("/api/current")).json();
    return { people: now.people.length, incomes: now.incomes.length };
  };
  const before = await entries();

  // The first time of each: a plain card.
  await say("i borrow 5000 from Felix\nlent 2000 to Anna\nreceived 3000 for old phone");
  await expect(tell.getByLabel("Borrowed from Felix")).toBeVisible();
  await expect(tell).not.toContainText("Looks recorded already");
  await tell.getByRole("button", { name: "Save all 3" }).click();
  await expect(tell).toBeHidden();
  const saved = { people: before.people + 2, incomes: before.incomes + 2 };
  expect(await entries()).toEqual(saved);

  // The same words again: each is named, and there is no Save all.
  await say("i borrow 5000 from Felix\nlent 2000 to Anna\nreceived 3000 for old phone");
  await expect(tell.getByLabel("Borrowed from Felix")).toContainText(
    "Looks recorded already: Felix, Rs 5,000, today.",
  );
  await expect(tell.getByLabel("Lent to Anna")).toContainText(
    "Looks recorded already: Anna, Rs 2,000, today.",
  );
  await expect(tell.getByText("Looks recorded already")).toHaveCount(3);
  await expect(tell.getByRole("button", { name: "Save all 3" })).toHaveCount(0);
  if (process.env.SHOTS) {
    await expect(page.getByText("3 saved")).toBeHidden({ timeout: 20_000 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: `${process.env.SHOTS}/loan-in-already-${colorScheme}.png` });
    }
  }
  for (let left = 3; left > 0; left--) await tell.getByRole("button", { name: "Skip it" }).first().click();
  await expect(tell).toBeHidden();
  expect(await entries()).toEqual(saved);

  // Money got back, then said again; a second one is real, so it can be added.
  await say("Anna paid me back 500");
  await tell.getByLabel("Got back from Anna").getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  await say("Anna paid me back 500");
  await expect(tell.getByLabel("Got back from Anna")).toContainText(
    "Looks recorded already: Anna, Rs 500, today.",
  );
  await tell.getByRole("button", { name: "Add it again" }).click();
  await expect(tell).toBeHidden();
  expect(await entries()).toEqual({ ...saved, incomes: saved.incomes + 2 });
});

// SAB-203: money moved between places twice. The moves are no part of what the phone holds: asked for here.
test("tell it a move twice: it says which, skips it, and other places or amounts are no double", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await addPlaces(page, [
    ["Lotus Bank", "50,000"],
    ["Purse", "2,000"],
    ["Drawer", "1,000"],
  ]);
  let asked = 0;
  page.on("request", (r) => {
    if (r.method() === "GET" && r.url().includes("/api/places/moves")) asked += 1;
  });
  await page.reload();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  const move = tell.getByLabel("Move money");
  const say = async (text: string) => {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
    await tell.getByLabel("What happened").fill(text);
    await tell.getByRole("button", { name: "Read it" }).click();
  };
  const holds = async () => {
    const { places } = await (await page.request.get("/api/current")).json();
    return Object.fromEntries(
      places.map((p: { name: string; balanceMinor: number; movedMinor: number }) => [
        p.name,
        (p.balanceMinor + p.movedMinor) / 100,
      ]),
    );
  };

  // A spend card has no use for them.
  await say("tea 120");
  await expect(tell.getByRole("button", { name: "Save" })).toBeEnabled();
  await tell.getByRole("button", { name: "Close" }).click();
  expect(asked).toBe(0);

  await say("moved 5000 from Lotus Bank to Purse");
  await expect(move.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(tell).not.toContainText("Looks recorded already");
  await move.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  const once = { "Lotus Bank": 45_000, Purse: 7_000, Drawer: 1_000 };
  expect(await holds()).toEqual(once);

  // Told again, and told by the bank: named both times, nothing goes in.
  await say("moved 5000 from Lotus Bank to Purse");
  await expect(move).toContainText("Looks recorded already: Lotus Bank → Purse, Rs 5,000, today.");
  if (process.env.SHOTS) {
    await expect(page.getByRole("status")).toBeHidden({ timeout: 20_000 });
    for (const width of [390, 320])
      for (const colorScheme of ["light", "dark"] as const) {
        await page.setViewportSize({ width, height: 844 });
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: `${process.env.SHOTS}/move-in-already-${width}-${colorScheme}.png` });
      }
  }
  await tell.getByRole("button", { name: "Skip it" }).click();
  await expect(tell).toBeHidden();
  expect(await holds()).toEqual(once);

  // Another amount, another place, the other way: real ones, with no word.
  await say(
    "moved 4000 from Lotus Bank to Purse\nmoved 5000 from Lotus Bank to Drawer\nmoved 5000 from Purse to Lotus Bank",
  );
  await expect(move).toHaveCount(3);
  await expect(tell.getByRole("button", { name: "Save all 3" })).toBeEnabled();
  await expect(tell).not.toContainText("Looks recorded already");
  await tell.getByRole("button", { name: "Close" }).click();

  // The same again is real this time.
  await say("moved 5000 from Lotus Bank to Purse");
  await tell.getByRole("button", { name: "Add it again" }).click();
  await expect(tell).toBeHidden();
  expect(await holds()).toEqual({ "Lotus Bank": 40_000, Purse: 12_000, Drawer: 1_000 });

  // The list can't be had: it says so, and the move can still go in.
  await page.route("**/api/places/moves?*", (route) => route.abort());
  await say("moved 5000 from Lotus Bank to Purse");
  await expect(move).toContainText("Couldn't check if this move is in already.");
  await expect(move.getByRole("button", { name: "Save" })).toBeEnabled();
  await tell.getByRole("button", { name: "Close" }).click();

  // No answer at all: Save waits a few seconds, not for good.
  await page.unroute("**/api/places/moves?*");
  await page.route("**/api/places/moves?*", () => {});
  await say("moved 5000 from Lotus Bank to Purse");
  await expect(move.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(move).toContainText("Couldn't check if this move is in already.", { timeout: 10_000 });
  await expect(move.getByRole("button", { name: "Save" })).toBeEnabled();
});

// SAB-205: Change opens one card's form; the other cards wait, and Tell it comes back with them.
const tellCards = async (page: Page, words: string, count: number) => {
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  await tell.getByLabel("What happened").fill(words);
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByRole("group")).toHaveCount(count);
  return tell;
};
const spendsIn = async (page: Page) =>
  ((await (await page.request.get("/api/current")).json()) as { spends: { amountMinor: number }[] }).spends
    .map((s) => s.amountMinor)
    .sort((a, b) => a - b);

test("tell it two spends, Change on one: the other card is still there after Save, and after Close", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const tell = await tellCards(page, "kottu 530\nbank charge 25", 2);
  const [first, second] = [tell.getByRole("group").nth(0), tell.getByRole("group").nth(1)];
  const sheet = page.getByRole("dialog", { name: "Add a spend" });

  // Closed without saving: both cards as they were.
  await first.getByRole("button", { name: "Change" }).click();
  await expect(sheet.getByTestId("sheet-amount")).toHaveText("Rs 530");
  await expect(tell).toBeHidden();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(tell.getByLabel("What happened")).toHaveValue("kottu 530\nbank charge 25");
  for (const c of [first, second]) await expect(c.getByRole("button")).toHaveText(["Save", "Change"]);
  await expect(tell.getByRole("button", { name: "Save both" })).toBeVisible();
  expect(await spendsIn(page)).toEqual([]);

  // Saved in the form: that card says so, the other is still to save.
  await first.getByRole("button", { name: "Change" }).click();
  await sheet.getByRole("button", { name: /^Save/ }).click();
  await expect(first).toContainText("Saved");
  await expect(first.getByRole("button")).toHaveCount(0);
  await expect(second.getByRole("button")).toHaveText(["Save", "Change"]);
  await expect(sheet).toBeHidden();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/change-saved.png` });
  expect(await spendsIn(page)).toEqual([53_000]);

  // Undo takes it out: its card can be saved again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(first.getByRole("button")).toHaveText(["Save", "Change"]);
  await tell.getByRole("button", { name: "Save both" }).click();
  await expect(tell).toBeHidden();
  expect(await spendsIn(page)).toEqual([2_500, 53_000]);

  // The last card saved in its form: nothing is left, so Tell it stays closed.
  await tellCards(page, "plain tea 60\nshort eats 90", 2);
  await first.getByRole("button", { name: "Save" }).click();
  await expect(first).toContainText("Saved");
  await second.getByRole("button", { name: "Change" }).click();
  await sheet.getByRole("button", { name: /^Save/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("status")).toContainText("Spend saved");
  await expect(tell).toBeHidden();
  expect(await spendsIn(page)).toEqual([2_500, 6_000, 9_000, 53_000]);
});

test("tell it, Change on a card with a page of its own: Tell it is back after Back, and after Save", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await addPlaces(page, [
    ["Lotus Bank", "50,000"],
    ["Purse", "2,000"],
  ]);
  const tell = await tellCards(page, "lent 2,000 to Felix\nmoved 5,000 from Lotus Bank to Purse\nbun 80", 3);
  const [lent, move, bun] = [0, 1, 2].map((n) => tell.getByRole("group").nth(n)) as [
    Locator,
    Locator,
    Locator,
  ];

  // Its page, and back with nothing entered.
  await lent.getByRole("button", { name: "Change" }).click();
  await expect(page).toHaveURL(/#Lend$/);
  await expect(tell).toBeHidden();
  await page.getByRole("link", { name: "← Back" }).click();
  for (const c of [lent, move, bun]) await expect(c.getByRole("button")).toHaveText(["Save", "Change"]);

  // Entered there: its card is saved, the others wait.
  await lent.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("To whom").fill("Felix");
  await page.getByLabel("Amount (LKR)").fill("2000");
  await page.getByRole("button", { name: "Lend" }).click();
  await expect(lent).toContainText("Saved");
  await expect(bun.getByRole("button")).toHaveText(["Save", "Change"]);

  // Split with others, from a spend's form: its page is not covered, and Back brings the cards.
  await bun.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await sheet.getByRole("link", { name: "Split with others" }).click();
  await expect(page.getByRole("heading", { name: "Split a bill" })).toBeVisible();
  await expect(tell).toBeHidden();
  await page.getByRole("link", { name: "← Back" }).click();
  await expect(bun.getByRole("button")).toHaveText(["Save", "Change"]);

  // Move money stays on its page after it saved.
  await move.getByRole("button", { name: "Change" }).click();
  await expect(page).toHaveURL(/#Places$/);
  await page.getByRole("button", { name: "Move money" }).click();
  const moving = page.getByRole("region", { name: "Move money" });
  await moving.getByLabel("From").selectOption({ label: "Lotus Bank" });
  await moving.getByLabel("To").selectOption({ label: "Purse" });
  await moving.getByLabel("Amount (LKR)").fill("5000");
  await moving.getByRole("button", { name: "Move", exact: true }).click();
  await expect(move).toContainText("Saved");
  await expect(lent).toContainText("Saved");
  await bun.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();

  const now = (await (await page.request.get("/api/current")).json()) as {
    people: unknown[];
    places: { movedMinor: number }[];
  };
  expect(now.people).toHaveLength(1);
  // Out of the bank: the move, the loan and the bun, each once.
  expect(now.places.map((p) => p.movedMinor).sort((a, b) => a - b)).toEqual([-708_000, 500_000]);
  expect(await spendsIn(page)).toEqual([8_000]);
});

// SAB-204: a time typed for a spend is that spend's own: on its card, in its form, and saved.
test("tell it two spends, each with its time: shown, kept by Change, and saved", async ({ page }) => {
  await signInFreshToToday(page);
  const tell = await tellCards(page, "kottu 530 at 00:01, bank charge 25 at 12:02 am", 2);
  const [first, second] = [tell.getByRole("group").nth(0), tell.getByRole("group").nth(1)];
  await expect(first).toContainText("Today 00:01");
  await expect(second).toContainText("Today 00:02");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/typed-times.png` });

  await first.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByLabel("Time")).toHaveValue("00:01");
  await expect(sheet.getByLabel("Note")).toHaveValue("Kottu");
  await sheet.getByRole("button", { name: /^Save/ }).click();
  await expect(first).toContainText("Saved");
  await second.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();

  await page.goto("/#Spends");
  await expect(page.locator("main")).toContainText("00:01");
  await expect(page.locator("main")).toContainText("00:02");
});

// SAB-213: two card messages pasted together are read on the phone, a card each with its own time.
test("tell it two pasted card messages: a card each, with its own shop and time, both saved", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const today = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo" }).format(new Date());
  const buy = (shop: string, amount: string, time: string) =>
    `Dear Cardholder, Purchase at ${shop} COLOMBO LK for LKR ${amount} on ${today} ${time} has been authorised on your credit card #4321 Card AVL BAL 90,000.00`;
  const paste = `${buy("GREEN FUEL", "1,000.00", "12:01 AM")}\n\n${buy("LEAF MARKET", "2,000.00", "12:02 AM")}`;
  const tell = await tellCards(page, paste, 2);
  const [fuel, leaf] = [tell.getByRole("group").nth(0), tell.getByRole("group").nth(1)];
  for (const words of ["Green Fuel Colombo", "Rs 1,000", "Today 00:01"])
    await expect(fuel).toContainText(words);
  for (const words of ["Leaf Market Colombo", "Rs 2,000", "Today 00:02"])
    await expect(leaf).toContainText(words);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/two-messages.png` });
  await tell.getByRole("button", { name: "Save both" }).click();
  await expect(tell).toBeHidden();
  expect((await spendsIn(page)).sort((a, b) => a - b)).toEqual([100_000, 200_000]);

  await page.goto("/#Spends");
  await expect(page.locator("main")).toContainText("00:01");
  await expect(page.locator("main")).toContainText("00:02");
});

// SAB-215: a spend with no pot said offers the pots on its card; a tap picks one before Save.
const withPots = async (page: Page, pots: [name: string, amount: string][]) => {
  for (const [name, amount] of pots) {
    await page.getByRole("button", { name: "Add a spend" }).click();
    await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
    const tell = page.getByRole("dialog", { name: "Tell it" });
    await tell.getByLabel("What happened").fill(`set aside ${amount} for ${name} this month`);
    await tell.getByRole("button", { name: "Read it" }).click();
    await tell.getByRole("button", { name: "Save", exact: true }).click();
    await expect(tell).toBeHidden();
  }
};
const readSpends = async (page: Page, words: string, count: number) => {
  // A picture without the last message over the card.
  if (process.env.SHOTS) await expect(page.getByRole("status")).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  await tell.getByLabel("What happened").fill(words);
  await tell.getByRole("button", { name: "Read it" }).click();
  const cards = tell.getByRole("group", { name: /^Spend · / });
  await expect(cards).toHaveCount(count);
  return { tell, cards };
};
type Now = {
  freeMoneyMinor: number;
  pots: { id: string; name: string; currency: string }[];
  spends: { amountMinor: number; potId: string | null; note: string | null }[];
};
const now = async (page: Page) => (await (await page.request.get("/api/current")).json()) as Now;
/** Each spend's note and its pot's name. */
const spendPots = async (page: Page) => {
  const { pots, spends } = await now(page);
  return Object.fromEntries(
    spends.map((s) => [s.note, pots.find((p) => p.id === s.potId)?.name ?? "Free money"]),
  );
};

test("tell it a spend with no pot said: a tap on its card puts it in the pot, before Save", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await addPlaces(page, [["Wallet", "50,000"]]);
  await withPots(page, [
    ["treats", "5,000"],
    ["fuel", "4,000"],
  ]);
  const free = await page.getByTestId("allowance").innerText();
  const { tell, cards } = await readSpends(page, "add 650 egg hoppers from wallet", 1);
  const line = cards.getByRole("group", { name: "Spend from" });
  await expect(line.getByRole("button")).toHaveText(["Free money", "Treats", "Fuel"]);
  await expect(line.getByRole("button", { name: "Free money" })).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveAccessibleName("Spend · Free money");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pots-free.png` });

  // A tap picks, another changes it back, and nothing is saved by either.
  const colour = () => cards.evaluate((c) => c.className);
  const before = await colour();
  await line.getByRole("button", { name: "Treats" }).click();
  await expect(cards).toHaveAccessibleName("Spend · Treats");
  await expect(line.getByRole("button", { name: "Treats" })).toHaveAttribute("aria-pressed", "true");
  expect(await colour()).not.toBe(before);
  await line.getByRole("button", { name: "Free money" }).click();
  await expect(cards).toHaveAccessibleName("Spend · Free money");
  expect(await colour()).toBe(before);
  await line.getByRole("button", { name: "Treats" }).click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pots-picked.png` });
  expect((await now(page)).spends).toEqual([]);

  await cards.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  expect(await spendPots(page)).toEqual({ "Egg hoppers": "Treats" });
  // Out of the pot, not out of free money.
  await expect(page.getByTestId("allowance")).toHaveText(free, { useInnerText: true });
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Plan" }).click();
  await expect(page.getByTestId("pot").filter({ hasText: "Treats" })).toContainText(
    "Rs 4,350 left of Rs 5,000",
  );

  // In already: the card still says so with a pot picked. A pot said in the words: no line.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();
  const again = await readSpends(page, "add 650 egg hoppers from wallet", 1);
  await expect(again.cards).toContainText("Looks recorded already");
  await again.cards.getByRole("button", { name: "Fuel" }).click();
  await expect(again.cards).toHaveAccessibleName("Spend · Fuel");
  await expect(again.cards).toContainText("Looks recorded already");
  await tell.getByLabel("What happened").fill("fuel 900");
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(cards).toHaveAccessibleName("Spend · Fuel");
  await expect(line).toHaveCount(0);
});

test("tell it two spends: a pot picked on one stays after Change on the other, and each is saved in its own", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await withPots(page, [["treats", "5,000"]]);
  const { tell, cards } = await readSpends(page, "kottu 530\nbank charge 25", 2);
  const [kottu, charge] = [cards.nth(0), cards.nth(1)];
  await kottu.getByRole("button", { name: "Treats" }).click();
  await expect(kottu).toHaveAccessibleName("Spend · Treats");
  await expect(charge).toHaveAccessibleName("Spend · Free money");

  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await charge.getByRole("button", { name: "Change" }).click();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(kottu).toHaveAccessibleName("Spend · Treats");
  // Its own form opens with the pot picked.
  await kottu.getByRole("button", { name: "Change" }).click();
  await expect(sheet.getByRole("button", { name: "Treats" })).toHaveAttribute("aria-pressed", "true");
  await sheet.getByRole("button", { name: "Close" }).click();

  await tell.getByRole("button", { name: "Save both" }).click();
  await expect(tell).toBeHidden();
  expect(await spendPots(page)).toEqual({ Kottu: "Treats", "Bank charge": "Free money" });

  // Saved: its line goes, and it still says its pot.
  const more = await readSpends(page, "plain tea 60\nshort eats 90", 2);
  await more.cards.nth(0).getByRole("button", { name: "Treats" }).click();
  await more.cards.nth(0).getByRole("button", { name: "Save" }).click();
  await expect(more.cards.nth(0)).toContainText("Saved");
  await expect(more.cards.nth(0)).toHaveAccessibleName("Spend · Treats");
  await expect(more.cards.nth(0).getByRole("button")).toHaveCount(0);
});

test("tell it on a 320 px phone: many pots and a long name slide on the card, which grows no wider", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await withPots(page, [
    ["snacks", "500"],
    ["garden and balcony plants with pots", "500"],
    ["books", "500"],
    ["bus", "500"],
    ["gifts", "500"],
    ["cinema", "500"],
  ]);
  await page.setViewportSize({ width: 320, height: 640 });
  const { tell, cards } = await readSpends(page, "egg hoppers 650", 1);
  const line = cards.getByRole("group", { name: "Spend from" });
  await expect(line.getByRole("button")).toHaveCount(7);
  const card = (await cards.boundingBox())!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(320);
  const around = (await line.boundingBox())!;
  expect(around.x).toBeGreaterThanOrEqual(card.x);
  expect(around.x + around.width).toBeLessThanOrEqual(card.x + card.width);
  const slides = await line.evaluate((l) => [l.scrollWidth, l.clientWidth] as [number, number]);
  expect(slides[0]).toBeGreaterThan(slides[1]);
  expect(await tell.evaluate((t) => t.scrollWidth - t.clientWidth)).toBe(0);
  for (const b of await cards.getByRole("button").all())
    expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pots-320.png` });
  const last = line.getByRole("button").last();
  await last.click();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pots-320-last.png` });
});

test("tell it a pasted card message: its spend offers the pots too, and is saved in the one tapped", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await withPots(page, [["treats", "5,000"]]);
  const today = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo" }).format(new Date());
  const { tell, cards } = await readSpends(
    page,
    `Dear Cardholder, Purchase at LEAF MARKET COLOMBO LK for LKR 650.00 on ${today} 12:01 AM has been authorised on your credit card #4321 Card AVL BAL 90,000.00`,
    1,
  );
  await cards.getByRole("button", { name: "Treats" }).click();
  await cards.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  expect(await spendPots(page)).toEqual({ "Leaf Market Colombo": "Treats" });
});

// SAB-219: money the balances miss already. Made-up places and amounts.
test("tell it a spend from free money and no place: no balance moves, and the place used last stays", async ({
  page,
}) => {
  await signInFreshToToday(page);
  await addPlaces(page, [
    ["Lotus Bank", "50,000"],
    ["Purse", "2,000"],
  ]);
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  const balances = async (purse: string) => {
    await page.goto("/#Places");
    await expect(page.getByTestId("place-balance-Purse")).toHaveText(purse);
    await expect(page.getByTestId("place-balance-Lotus Bank")).toHaveText("Rs 50,000");
    await page.goto("/#Today");
  };

  // The Purse is the place used last.
  await page.getByRole("button", { name: "Add a spend" }).click();
  await sheet.getByLabel("Paid from").selectOption({ label: "Purse" });
  for (const d of "100") await sheet.getByRole("button", { name: d, exact: true }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
  await balances("Rs 1,900");

  const tell = await tellCards(page, "small cash spend 70 from free money, no place", 1);
  const card = tell.getByLabel("Spend · Free money");
  // A picture for the pull request, only when asked for: without the toast of the spend before.
  if (process.env.SHOTS) {
    await expect(page.getByText("Spend saved")).toBeHidden({ timeout: 20_000 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({ path: `${process.env.SHOTS}/no-place.png` });
    await page.emulateMedia({ colorScheme: "light" });
  }
  await expect(card).toContainText("No place");
  await expect(card).toContainText("Small cash spend");
  await expect(card).not.toContainText("usual place");
  await expect(card).not.toContainText(/free money no place/i);

  await card.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  expect(await spendsIn(page)).toEqual([7_000, 10_000]);
  await balances("Rs 1,900");

  // Change opens the form on No place; saved there, none moves either.
  await tellCards(page, "tea 50 no place", 1);
  await card.getByRole("button", { name: "Change" }).click();
  await expect(sheet.getByLabel("Paid from").locator("option:checked")).toHaveText("No place");
  await expect(sheet.getByLabel("Note")).toHaveValue("Tea");
  await sheet.getByRole("button", { name: /^Save/ }).click();
  await expect(sheet).toBeHidden();
  expect(await spendsIn(page)).toEqual([5_000, 7_000, 10_000]);
  await balances("Rs 1,900");

  // Nothing said: the place used last, still the Purse.
  await tellCards(page, "bun 200", 1);
  await expect(card).toContainText("From your usual place");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  await balances("Rs 1,700");
});
