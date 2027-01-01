import { expect, type Page, test } from "@playwright/test";
import { keepForOffline, shareFromPhone, signInFreshToToday } from "./helpers";

// Journey: credit left is checked with the bank's message (SAB-212, spec 9). Made-up shops and amounts only.

const dayIn = (locale: string, o: Intl.DateTimeFormatOptions = {}) =>
  new Intl.DateTimeFormat(locale, { timeZone: "Asia/Colombo", ...o }).format(new Date());
const message = (shop: string, amount: string, time: string, left: string) =>
  `Dear Cardholder, Purchase at ${shop} COLOMBO LK for LKR ${amount} on ${dayIn("en-GB")} ${time} has been authorised on your credit card #4321 Card AVL BAL ${left}`;

if (process.env.SHOTS) test.setTimeout(180_000);

const main = (page: Page) => page.getByRole("navigation", { name: "Main" });

/** From anywhere: a card's own page has only Back, no tabs. */
async function toToday(page: Page) {
  const back = page.getByRole("link", { name: "← Back" });
  const today = main(page).getByRole("link", { name: "Today" });
  await expect(back.or(today).first()).toBeVisible();
  if (await back.isVisible()) await back.click();
  await today.click();
}

/** One phone screen in light and dark, when pictures are asked for. */
async function shot(page: Page, name: string) {
  const dir = process.env.SHOTS;
  if (!dir) return;
  await expect(page.getByRole("status")).toHaveCount(0, { timeout: 15_000 });
  for (const width of [390, 320])
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: `${dir}/${name}-${width}-${colorScheme}.png` });
    }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
}

async function addCard(page: Page, name: string) {
  await main(page).getByRole("link", { name: "Money" }).click();
  await page
    .getByRole("link", { name: /^\+ Add a/ })
    .filter({ hasText: "card" })
    .click();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toContainText(`${name} added`);
  await toToday(page);
}

async function paste(page: Page, text: string, save: string) {
  await toToday(page);
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  await tell.getByLabel("What happened").fill(text);
  await tell.getByRole("button", { name: "Read it" }).click();
  await tell.getByRole("button", { name: save, exact: true }).click();
  await expect(tell).toBeHidden();
}

const openCard = async (page: Page) => {
  await toToday(page);
  await page.getByTestId("today-card").getByRole("link", { name: /Visa/ }).click();
};
const free = async (page: Page, amount: string) => {
  await toToday(page);
  await expect(page.getByTestId("free-money")).toHaveText(amount);
};

test("the bank's figure: a limit to use, the same, a difference, and each button to its end", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInFreshToToday(page);
  await addCard(page, "Visa");
  const today = dayIn("en-GB", { day: "numeric", month: "short" });
  const check = page.getByTestId("bank-check");
  const words = page.getByTestId("card-bank-Visa");

  // Two messages pasted together: the newest one's figure, both spends before it. No limit is set by itself.
  const two = `${message("GREEN FUEL", "1,000.00", "12:01 AM", "199,000.00")}\n\n${message("LEAF MARKET", "2,000.00", "12:02 AM", "197,000.00")}`;
  await paste(page, two, "Save both");
  await free(page, "Rs 87,000");
  await openCard(page);
  await expect(check).toHaveText("Looks like your limit is Rs 200,000.");
  await expect(page.getByTestId("card-limit")).toHaveCount(0);
  await shot(page, "limit-offered");
  await page.getByRole("button", { name: "Use it" }).click();
  await expect(page.getByRole("status")).toContainText("Visa limit Rs 200,000");
  await expect(check).toHaveText(`Same as the bank, ${today}`);
  await expect(page.getByTestId("card-left-Visa")).toHaveText("Rs 197,000 left to use");
  await shot(page, "same");
  // It agrees: nothing extra on Today and Money.
  await free(page, "Rs 87,000");
  await expect(words).toHaveCount(0);
  await main(page).getByRole("link", { name: "Money" }).click();
  await expect(page.getByTestId("card-balance-Visa")).toBeVisible();
  await expect(words).toHaveCount(0);

  // A spend he forgot: the bank has less. Quiet words on Today and Money, no figure moved.
  await paste(page, message("TEA HUT", "500.00", "12:03 AM", "193,300.00"), "Save");
  await free(page, "Rs 86,500");
  await expect(words).toHaveText("Bank says Rs 3,200 less");
  await expect(page.getByTestId("card-left-Visa")).toHaveText("Rs 196,500 left to use");
  await shot(page, "differs-today");
  await main(page).getByRole("link", { name: "Money" }).click();
  await expect(page.getByTestId("card-balance-Visa")).toBeVisible();
  await expect(words).toHaveText("Bank says Rs 3,200 less");
  await words.scrollIntoViewIfNeeded();
  await shot(page, "differs-money");
  await openCard(page);
  await expect(check).toHaveText("Bank says Rs 3,200 less");
  await page.evaluate("window.scrollTo(0, 0)");
  await shot(page, "differs");

  // Check the spends: the list; the one that is missing goes in, and both agree.
  await page.getByRole("button", { name: "Check the spends" }).click();
  const list = page.getByRole("heading", { name: "Card spends this cycle" });
  await expect(list).toBeFocused();
  await expect(list).toBeInViewport();
  await toToday(page);
  await page.getByRole("button", { name: "Add a spend" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  for (const d of "3200") await sheet.getByRole("button", { name: d, exact: true }).click();
  await sheet.getByLabel("Card").check();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("free-money")).toHaveText("Rs 83,300");
  await expect(words).toHaveCount(0);
  await openCard(page);
  await expect(check).toHaveText(`Same as the bank, ${today}`);

  // Gone again, it was no spend: then the limit is what changed.
  await page
    .getByRole("region", { name: "Card spends this cycle" })
    .getByRole("button")
    .filter({ hasText: "3,200" })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(check).toHaveText("Bank says Rs 3,200 less");
  await page.getByRole("button", { name: "The limit changed" }).click();
  const limit = page.getByRole("dialog", { name: "Card limit" });
  await expect(limit.getByLabel("Limit (LKR)")).toHaveValue("196800");
  await limit.getByRole("button", { name: "Save" }).click();
  await expect(check).toHaveText(`Same as the bank, ${today}`);
  await expect(page.getByTestId("card-left-Visa")).toHaveText("Rs 193,300 left to use");
  await free(page, "Rs 86,500");
});

test("never checked, then checked too long ago", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInFreshToToday(page);
  await addCard(page, "Visa");
  const words = page.getByTestId("card-bank-Visa");
  const check = page.getByTestId("bank-check");
  await page.getByTestId("today-card").getByRole("button", { name: "Set the limit" }).click();
  const limit = page.getByRole("dialog", { name: "Card limit" });
  await limit.getByLabel("Limit (LKR)").fill("200000");
  await limit.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("card-left-Visa")).toHaveText("Rs 200,000 left to use");
  await expect(words).toHaveCount(0);
  await openCard(page);
  await expect(check).toHaveText("Worked out from what you entered");
  await shot(page, "never");

  const today = dayIn("en-GB", { day: "numeric", month: "short" });
  await paste(page, message("TEA HUT", "62,400.00", "12:01 AM", "137,600.00"), "Save");
  await openCard(page);
  await expect(check).toHaveText(`Same as the bank, ${today}`);

  await page.clock.setFixedTime(Date.now() + 15 * 86_400_000);
  await page.reload();
  await expect(check).toHaveText(`Last checked with the bank ${today}`);
  await shot(page, "old");
  await toToday(page);
  await expect(words).toHaveText(`Last checked with the bank ${today}`);
  await shot(page, "old-today");
});

// The other ways in: forwarded by the phone (added as it is, and through Change), and shared into the app.
test.describe("forwarded and shared", () => {
  test.use({ serviceWorkers: "allow" });

  test("a forwarded and a shared message bring the bank's figure too; a skipped one does not", async ({
    page,
  }) => {
    await signInFreshToToday(page);
    await keepForOffline(page);
    await addCard(page, "Visa");
    const check = page.getByTestId("bank-check");
    const offered = async (limit: string) => {
      await openCard(page);
      await expect(check).toHaveText(`Looks like your limit is ${limit}.`);
      await toToday(page);
    };
    const { key } = await (await page.request.post("/api/agent-keys", { data: { name: "Phone" } })).json();
    const sms = async (text: string) => {
      const sent = await page.request.post("/api/agent/sms", {
        headers: { authorization: `Bearer ${key}` },
        data: { from: "LOTUSBANK", text, sentStamp: Date.now(), receivedStamp: Date.now(), sim: "sim1" },
      });
      expect(sent.status()).toBe(201);
      await page.reload();
    };
    const ask = page.getByTestId("bank-ask");

    await sms(message("BOOK NOOK", "990.00", "12:01 AM", "50,000.00"));
    await ask.getByRole("button", { name: "Skip" }).click();
    await expect(ask).toHaveCount(0);
    await openCard(page);
    await expect(page.getByRole("heading", { name: "Visa" })).toBeVisible();
    await expect(check).toHaveCount(0);
    await toToday(page);

    await sms(message("TEA HUT", "450.00", "12:02 AM", "99,550.00"));
    await ask.getByRole("button", { name: "Add" }).click();
    await expect(ask).toHaveCount(0);
    await offered("Rs 100,000");

    await sms(message("GREEN FUEL", "1,000.00", "12:03 AM", "108,550.00"));
    await ask.getByRole("button", { name: "Change" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(ask).toHaveCount(0);
    await offered("Rs 110,000");

    await shareFromPhone(page, message("LEAF MARKET", "2,000.00", "12:04 AM", "116,550.00"));
    await page.getByTestId("shared-message").getByRole("button", { name: "Read it" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await offered("Rs 120,000");
    await expect(page.getByTestId("free-money")).toHaveText("Rs 86,550");
  });
});
