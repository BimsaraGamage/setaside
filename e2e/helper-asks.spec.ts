import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { addPlaces, signInFresh, signInFreshToToday } from "./helpers";

// Journey: Tell it with the laptop helper (SAB-189, ADR 0009). The laptop is a stand-in here: it takes the ask
// and answers it as the test says. Made-up data; a demo user of its own, given a helper key like his is.

// A request still on its way through the route when a test ends must not fail the run.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

type Taken = {
  id: string;
  claim: string;
  round: number;
  text: string;
  data: { today: string; recent: { id: string; kind: string; note?: string }[] };
  rounds: { words: string }[];
  saved: { note: string | null }[];
};

/** Gives the signed-in demo user a helper, and returns its laptop. */
async function laptopOf(page: Page, request: APIRequestContext) {
  const session = (await (await page.request.get("/api/auth/get-session")).json()) as {
    user: { email: string };
  };
  const file = join(tmpdir(), `helper-key-${crypto.randomUUID()}`);
  execFileSync("node", ["scripts/helper-key.mjs", "--email", session.user.email, "--out", file, "--local"]);
  const headers = { authorization: `Bearer ${readFileSync(file, "utf8").trim()}` };
  rmSync(file);
  const post = (path: string, data: object) => request.post(`/api/helper/${path}`, { headers, data });
  return {
    seen: (waitsUntil: number | null) => post("seen", { waitsUntil }),
    /** Takes the one waiting ask and answers it. */
    async answers(make: (t: Taken) => object): Promise<Taken> {
      let ask: Taken | null = null;
      await expect
        .poll(async () => {
          ask = ((await (await post("take", {})).json()) as { ask: Taken | null }).ask;
          return ask !== null;
        })
        .toBe(true);
      const t = ask as unknown as Taken;
      const res = await post(`asks/${t.id}/answer`, { claim: t.claim, round: t.round, answer: make(t) });
      expect(await res.text()).toBe('{"ok":true}');
      return t;
    },
  };
}

/** The feedback an ask was filed as, as the feedback job left it (the server's part: helper-asks.test.ts). */
const feedbackIs = async (page: Page, id: string, status: string, reply: string | null = null) => {
  await page.unroute("**/api/helper-asks");
  await page.route("**/api/helper-asks", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const json = (await response.json()) as { asks: { id: string; filed: object | null }[] };
    for (const a of json.asks) if (a.id === id) a.filed = { status, reply };
    await route.fulfill({ response, json });
  });
};

const spend = (t: Taken, note: string, amount: number, more: object = {}) => ({
  kind: "spend",
  amountMinor: amount * 100,
  currency: "LKR",
  on: t.data.today,
  dueOn: null,
  note,
  potId: null,
  placeId: null,
  toPlaceId: null,
  cardId: null,
  personId: null,
  personName: null,
  spendId: null,
  commitmentId: null,
  way: null,
  gotMinor: null,
  sameAs: null,
  unsure: [],
  ...more,
});
const cards = (say: string, entries: object[]) => ({ kind: "cards", say, entries });

const openTell = async (page: Page, helper = true) => {
  await page.getByRole("button", { name: "Add a spend" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: "Tell it" }).click();
  const tell = page.getByRole("dialog", { name: "Tell it" });
  // The longer box: the phone has heard of the helper. Read before that, a sentence never goes to the laptop.
  await expect(tell.getByLabel("What happened")).toHaveAttribute("maxlength", helper ? "1000" : "300");
  return tell;
};
/** Pictures for the pull request: only when asked for. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.SHOTS;
  if (!dir) return;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: `${dir}/${name}-${colorScheme}.png` });
  }
};

test("what the phone can't read: the laptop's cards, a correction, one save and one undo", async ({
  page,
  request,
}) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const tell = await openTell(page);
  await expect(tell).toContainText("your laptop reads with Claude");
  await shot(page, "0-first");
  const words = "got back from the trip, fuel was fifteen hundred and we ate for 900 then paid 200 parking";
  await tell.getByLabel("What happened").fill(words);
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell).toContainText("Reading it…");
  await expect(tell).toContainText("Asking your laptop");
  await shot(page, "1-asked");

  // Closed and opened again: it goes on.
  await tell.getByRole("button", { name: "Close" }).click();
  await laptop.answers((t) =>
    cards("Three spends.", [spend(t, "Fuel", 1500), spend(t, "Food", 900), spend(t, "Parking", 200)]),
  );
  await expect(page.getByTestId("helper-ask")).toContainText("Ready to check");
  await shot(page, "today-ready");
  await page.getByTestId("helper-ask").getByRole("button", { name: "Open" }).click();
  await expect(tell).toContainText("Read by your laptop. Check it, then save.");
  await expect(tell.getByLabel("Spend · Free money")).toHaveCount(3);
  await shot(page, "2-cards");

  // One saved, then what is wrong: the saved one is not offered again, the changed one says what it was.
  await tell
    .getByLabel("Spend · Free money")
    .filter({ hasText: "Parking" })
    .getByRole("button", { name: "Save" })
    .click();
  await expect(page.getByRole("status").filter({ hasText: "Spend saved" })).toBeVisible();
  await tell.getByRole("button", { name: "Not right?" }).click();
  await tell.getByLabel("What is wrong").fill("fuel was 1,200, not 1,500");
  await shot(page, "7-not-right");
  // Closing never loses his words.
  await tell.getByRole("button", { name: "Close" }).click();
  await page.getByTestId("helper-ask").getByRole("button", { name: "Open" }).click();
  await tell.getByRole("button", { name: "Not right?" }).click();
  await expect(tell.getByLabel("What is wrong")).toHaveValue("fuel was 1,200, not 1,500");
  await tell.getByRole("button", { name: "Read it again" }).click();
  const again = await laptop.answers((t) =>
    cards("Fuel is 1,200 now.", [spend(t, "Fuel", 1200), spend(t, "Food", 900)]),
  );
  expect(again.rounds.map((r) => r.words)).toEqual(["fuel was 1,200, not 1,500"]);
  expect(again.saved.map((s) => s.note)).toEqual(["Parking"]);
  await expect(tell).toContainText("You said: fuel was 1,200, not 1,500");
  await expect(tell.getByLabel("Spend · Free money").filter({ hasText: "Fuel" })).toContainText(
    "Changed, was Rs 1,500",
  );
  await shot(page, "8-changed");

  await tell.getByRole("button", { name: "Save both" }).click();
  await expect(tell).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "2 saved" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Fuel Rs 1,200" })).toBeVisible();
  await expect(page.getByTestId("helper-ask")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Fuel Rs 1,200" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Food Rs 900" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Parking Rs 200" })).toBeVisible();
});

test("a question, one recorded already, one it can't do, and one it could not read", async ({
  page,
  request,
}) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  let tell = await openTell(page);
  const say = async (words: string) => {
    await tell.getByLabel("What happened").fill(words);
    await tell.getByRole("button", { name: "Read it" }).click();
    await expect(tell).toContainText("Reading it…");
  };

  await say("gave the shop five hundred or so for the thing we talked about");
  await laptop.answers(() => ({
    kind: "question",
    question: "Was the Rs 500 a spend or money lent?",
    options: ["A spend", "Money lent"],
  }));
  await expect(tell.getByRole("button", { name: "Neither" })).toBeVisible();
  await shot(page, "3-question");
  await tell.getByRole("button", { name: "A spend" }).click();
  await laptop.answers((t) => cards("A spend.", [spend(t, "Shop", 500)]));
  await tell.getByLabel("Spend · Free money").getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  await expect(page.getByRole("button", { name: "Shop Rs 500" })).toBeVisible();

  // The same again: he is told, and skips it.
  tell = await openTell(page);
  await say("gave the shop five hundred or so for the thing, as I said");
  await laptop.answers((t) =>
    cards("One spend.", [
      spend(t, "Shop", 500, { sameAs: t.data.recent.find((r) => r.note === "Shop")?.id }),
    ]),
  );
  await expect(tell).toContainText("Looks recorded already: Shop, Rs 500, today");
  await expect(tell.getByRole("button", { name: "Add it again" })).toBeVisible();
  await shot(page, "4-same");
  await tell.getByRole("button", { name: "Skip it" }).click();
  await expect(tell).toBeHidden();
  await expect(page.getByRole("button", { name: "Shop Rs 500" })).toHaveCount(1);
  await expect(page.getByTestId("helper-ask")).toHaveCount(0);

  // It can't do that yet.
  tell = await openTell(page);
  await say("split bill for the lights in 3 parts, 2 of them for later");
  await laptop.answers(() => ({ kind: "cant", say: "Setaside can't split a bill into parts yet." }));
  await expect(tell).toContainText("Setaside can't split a bill into parts yet.");
  await expect(tell).toContainText("Sent to be built. You get an alert when it is done");
  await shot(page, "5-cant");
  await tell.getByRole("button", { name: "Remove" }).click();

  // Not read: the filled-in form, and removing it.
  await say("gave the shop something, twelve or so, for the thing we talked about");
  await laptop.answers(() => ({ kind: "form" }));
  await expect(tell).toContainText("Your laptop could not get this right.");
  await tell.getByRole("button", { name: "Remove" }).click();
  await expect(tell.getByLabel("What happened")).toBeVisible();
});

// SAB-198: cards he no longer wants.
test("cards or a question he no longer wants: removed in one tap, what he saved stays", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const feedback: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/api/feedback")) feedback.push(r.url());
  });
  let tell = await openTell(page);
  const say = async (words: string) => {
    await tell.getByLabel("What happened").fill(words);
    await tell.getByRole("button", { name: "Read it" }).click();
    await expect(tell).toContainText("Reading it…");
  };
  const today = page.getByTestId("helper-ask");

  // None of them wanted: gone from Tell it and from Today, nothing entered.
  await say("got back from the trip, fuel was fifteen hundred and we ate for 900 then paid 200 parking");
  await laptop.answers((t) =>
    cards("Three spends.", [spend(t, "Fuel", 1500), spend(t, "Food", 900), spend(t, "Parking", 200)]),
  );
  await expect(tell.getByRole("button", { name: "Save all 3" })).toBeVisible();
  await tell.getByRole("button", { name: "Remove" }).scrollIntoViewIfNeeded();
  expect(await tell.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Every label on one line, on the smallest phone too.
  for (const name of ["Save all 3", "Not right?", "Remove"])
    expect((await tell.getByRole("button", { name }).boundingBox())?.height).toBeLessThan(52);
  await shot(page, "198-cards");
  await tell.getByRole("button", { name: "Close" }).click();
  await expect(today).toContainText("Ready to check");
  await today.getByRole("button", { name: "Open" }).click();
  await tell.getByRole("button", { name: "Remove" }).click();
  await expect(tell.getByLabel("What happened")).toHaveValue("");
  await tell.getByRole("button", { name: "Close" }).click();
  await expect(today).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Add a spend" })).toBeVisible();
  await expect(today).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Fuel|Food|Parking) Rs/ })).toHaveCount(0);

  // One saved first: it stays, the rest goes.
  tell = await openTell(page);
  await say("got back from town, the bus was sixty and we had tea for 100 then went home");
  await laptop.answers((t) => cards("Two spends.", [spend(t, "Bus", 60), spend(t, "Tea", 100)]));
  await tell
    .getByLabel("Spend · Free money")
    .filter({ hasText: "Bus" })
    .getByRole("button", { name: "Save" })
    .click();
  const rest = tell.getByRole("button", { name: "Remove the rest" });
  await expect(rest).toBeVisible();
  await rest.scrollIntoViewIfNeeded();
  await shot(page, "198-rest");
  await rest.click();
  await expect(tell.getByLabel("What happened")).toHaveValue("");

  // A question he won't answer.
  await say("gave the shop five hundred or so for the thing we talked about");
  await laptop.answers(() => ({
    kind: "question",
    question: "Was the Rs 500 a spend or money lent?",
    options: ["A spend", "Money lent"],
  }));
  await expect(tell.getByRole("button", { name: "Neither" })).toBeVisible();
  await shot(page, "198-question");
  await tell.getByRole("button", { name: "Remove" }).click();
  await expect(tell.getByLabel("What happened")).toHaveValue("");
  await tell.getByRole("button", { name: "Close" }).click();
  await expect(today).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Bus Rs 60" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tea Rs 100" })).toHaveCount(0);
  await expect(today).toHaveCount(0);
  expect(feedback).toEqual([]);
});

// SAB-194: the laptop does not notice it is in already; the phone does.
test("a loan said twice: the phone says it is in already", async ({ page, request }) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const say = async (words: string) => {
    await tell.getByLabel("What happened").fill(words);
    await tell.getByRole("button", { name: "Read it" }).click();
    await expect(tell).toContainText("Reading it…");
  };
  const loan = (t: Taken) =>
    cards("Money borrowed.", [spend(t, "", 5000, { kind: "borrowed", note: null, personName: "Felix" })]);
  let tell = await openTell(page);
  await say("borrowed five thousand or so from Felix for the thing");
  await laptop.answers(loan);
  await tell.getByLabel("Borrowed from Felix").getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();
  tell = await openTell(page);
  await say("borrowed five thousand or so from Felix, as I said");
  await laptop.answers(loan);
  await expect(tell).toContainText("Looks recorded already: Felix, Rs 5,000, today");
  await tell.getByRole("button", { name: "Skip it" }).click();
  await expect(tell).toBeHidden();
});

test("the laptop is off, then its Claude use is used up; three readings, then the filled-in form", async ({
  page,
  request,
}) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await page.reload();
  const tell = await openTell(page);
  // The phone's own rules read this one; what is wrong goes to the laptop with its cards.
  await tell.getByLabel("What happened").fill("lunch 900");
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByLabel("Spend · Free money")).toContainText("Rs 900");
  await tell.getByRole("button", { name: "Not right?" }).click();
  await tell.getByLabel("What is wrong").fill("it was dinner");
  await tell.getByRole("button", { name: "Read it again" }).click();
  await expect(tell).toContainText("Your laptop is not answering.");
  await expect(tell).toContainText("Kept. It is read when the laptop is back.");
  await shot(page, "6-off");
  await laptop.seen(Date.now() + 3_600_000);
  await expect(tell).toContainText("Your laptop's Claude use is used up for now.", { timeout: 15_000 });
  await shot(page, "6-used-up");

  for (const words of ["dinner was 950", "make it 960"]) {
    await laptop.answers((t) => cards("A spend.", [spend(t, "Dinner", 940)]));
    await tell.getByRole("button", { name: "Not right?" }).click();
    await tell.getByLabel("What is wrong").fill(words);
    await tell.getByRole("button", { name: "Read it again" }).click();
    await expect(tell).toContainText(`You said: ${words}`);
  }
  await laptop.answers((t) => cards("A spend.", [spend(t, "Dinner", 950)]));
  await tell.getByRole("button", { name: "Not right?" }).click();
  await expect(tell).toContainText("Your laptop could not get this right.");
  await shot(page, "9-form");
  await tell.getByRole("button", { name: "Open the filled-in form" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a spend" });
  await expect(sheet.getByTestId("sheet-amount")).toHaveText("Rs 950");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Dinner Rs 950" })).toBeVisible();
  await expect(page.getByTestId("helper-ask")).toHaveCount(0);
});

test("an account with no helper sees nothing of it, and can say what is not right", async ({ page }) => {
  await signInFreshToToday(page);
  const tell = await openTell(page, false);
  await expect(tell).not.toContainText("laptop");
  await tell.getByLabel("What happened").fill("lunch 900");
  await tell.getByRole("button", { name: "Read it" }).click();
  await tell.getByRole("button", { name: "Not right?" }).click();
  await expect(tell.getByRole("button", { name: "Read it again" })).toHaveCount(0);
  await tell.getByLabel("What is wrong").fill("it was dinner for 950");
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/feedback") && r.method() === "POST");
  await tell.getByRole("button", { name: "Just send it as feedback" }).click();
  expect((await sent).postDataJSON().text).toBe('Tell it: it was dinner for 999\n"lunch 999"');
  await expect(tell).toContainText("Sent: see Your feedback.");
  await tell.getByRole("button", { name: "Back" }).click();
  await expect(tell.getByLabel("Spend · Free money")).toBeVisible();
});

test("the alert opens its answer; a pot the phone read is put right", async ({ page, request }) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const tell = await openTell(page);
  await tell.getByLabel("What happened").fill("set aside 8000 for fuel");
  await tell.getByRole("button", { name: "Read it" }).click();
  await tell.getByRole("button", { name: "Not right?" }).click();
  await tell.getByLabel("What is wrong").fill("it is for the bike, 9000");
  await tell.getByRole("button", { name: "Read it again" }).click();
  await expect(tell).toContainText("Reading it…");
  const { id } = await laptop.answers((t) =>
    cards("A new pot.", [spend(t, "Bike", 9000, { kind: "pot", way: "set" })]),
  );
  await page.goto(`/?told=${id}`);
  await expect(tell).toContainText("You said: it is for the bike, 9000");
  await expect(tell).toContainText("Rs 9,000");
  await expect(page).not.toHaveURL(/told/);
  await tell.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tell).toBeHidden();
  await expect(page.getByText("Bike", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("helper-ask")).toHaveCount(0);
});

test("what it can't do shows how the fix is going, then can be tried again", async ({ page, request }) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await page.reload();
  const tell = await openTell(page);
  await tell.getByLabel("What happened").fill("split bill for the lights in 3 parts, 2 of them for later");
  await tell.getByRole("button", { name: "Read it" }).click();
  const { id } = await laptop.answers(() => ({
    kind: "cant",
    say: "Setaside can't split a bill into parts yet.",
  }));
  await expect(tell).toContainText("Sent to be built. You get an alert when it is done");

  await feedbackIs(page, id, "building");
  await page.goto(`/?told=${id}`);
  await expect(tell).toContainText("Now: Being built.");
  await shot(page, "6-building");
  await feedbackIs(page, id, "done", "A bill can be split into parts now.");
  await page.goto(`/?told=${id}`);
  await expect(tell).toContainText("This is done: try it again.");
  await expect(tell).toContainText("A bill can be split into parts now.");
  await expect(tell).not.toContainText("can't split a bill");
  await shot(page, "7-works");
  await tell.getByRole("button", { name: "Try it again" }).click();
  await expect(tell.getByLabel("What happened")).toHaveValue(
    "split bill for the lights in 3 parts, 2 of them for later",
  );
});

test("a request with no amount goes to the laptop, not to a spend card", async ({ page, request }) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const tell = await openTell(page);
  await tell.getByLabel("What happened").fill("please turn my budget into a song every monday");
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByText(/Asking your laptop|Spend · /).first()).toBeVisible();
  await shot(page, "request");
  await expect(tell).toContainText("Asking your laptop");
  await expect(tell.getByLabel("Spend · Free money")).toHaveCount(0);
});

// SAB-199: a made-up question about an entry. A card here would enter money never told as a spend.
test("a question about an entry goes to the laptop, not to a spend card", async ({ page, request }) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const tell = await openTell(page);
  await tell.getByLabel("What happened").fill("i think you haven't counted the 40 bank charge right?");
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByText(/Asking your laptop|Spend · /).first()).toBeVisible();
  await shot(page, "question");
  await expect(tell).toContainText("Asking your laptop");
  await expect(tell.getByLabel("Spend · Free money")).toHaveCount(0);
});

// SAB-196: made-up messages. A part of a paste is never saved alone.
test("several bank messages pasted together go to the laptop whole; one alone is still a spend", async ({
  page,
  request,
}) => {
  const debit =
    "Yr A/C **1234 Debited Rs. 3,000.00:[CEFTOUT/1234/100000000003/from Sam/CFT] on 05-12 10:20:00\nAs of available bal :Rs. 17,000.00 -0110000000";
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const tell = await openTell(page);
  const box = tell.getByLabel("What happened");

  await box.fill(debit);
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByLabel("Spend · Free money")).toBeVisible();
  await shot(page, "one-message");
  await expect(tell.getByLabel("Spend · Free money")).toContainText("Rs 3,000");

  await box.fill(
    `Yr A/C **1234 Credited Rs. 5,000.00:[EZ/FT/100000000001/FROM SAM] on 05-12 10:15:00\nAs of available bal :Rs. 20,000.00 -0110000000\n${debit}\nnimal 3000 settled with this`,
  );
  await tell.getByRole("button", { name: "Read it" }).click();
  await expect(tell.getByText(/Asking your laptop|Spend · /).first()).toBeVisible();
  await shot(page, "several-messages");
  await expect(tell).toContainText("Asking your laptop");
  await expect(tell.getByLabel("Spend · Free money")).toHaveCount(0);
});

// SAB-197: made-up messages.
test("dollars changed open Change money filled in, save once, and the bank's charge is marked to check", async ({
  page,
  request,
}) => {
  await signInFresh(page);
  await page.getByLabel("Spending currency").selectOption("LKR");
  await page.getByLabel("Salary currency").selectOption("USD");
  await page.getByLabel("Usual pay day").selectOption("25");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Amount (LKR)").fill("10000");
  await page.getByLabel("Amount (USD)").fill("100");
  await page.getByLabel(/Counting rate/).fill("300");
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByTestId("allowance")).toBeVisible();
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const tell = await openTell(page);
  await tell
    .getByLabel("What happened")
    .fill(
      "Yr A/C **1234 Credited Rs. 5,000.00:[EZ/FT/100000000001/FROM SAM] on 05-12 10:15:00\nAs of available bal :Rs. 20,000.00 -0110000000\nYr A/C **5678 Debited USD20.00:[EZ/FT/100000000001/FROM SAM] on 05-12 10:15:00\nAs of available bal :USD80.00 -0110000000\nbank took a charge too",
    );
  await tell.getByRole("button", { name: "Read it" }).click();
  await laptop.answers((t) =>
    cards("Dollars changed, and the bank's charge.", [
      spend(t, "", 20, { kind: "move", currency: "USD", note: null, gotMinor: 500_000 }),
      spend(t, "Bank charge", 25, { unsure: ["amountMinor"] }),
    ]),
  );
  const change = tell.getByLabel("Change USD");
  await expect(change).toContainText("$20 → Rs 5,000");
  await expect(change).toContainText("Changing money has its own page");
  await expect(tell.getByLabel("Spend · Free money")).toContainText("Rs 25 ?");
  await shot(page, "change-card");

  const feedback: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("feedback")) feedback.push(r.url());
  });
  await change.getByRole("button", { name: "Open Change money" }).click();
  await expect(page).toHaveURL(/#ChangeDollars\//);
  await expect(page.getByLabel("USD given")).toHaveValue("20");
  await expect(page.getByLabel("LKR received")).toHaveValue("5000");
  await shot(page, "change-page");
  await page.getByRole("button", { name: /^Save/ }).click();
  const list = page.getByRole("region", { name: "This cycle's conversions" });
  await expect(list.getByRole("button", { name: /\$20 → Rs 5,000/ })).toHaveCount(1);
  expect(feedback).toEqual([]);

  // Opened again: saved already, so nothing is filled in twice.
  await page.reload();
  await expect(list.getByRole("button", { name: /\$20 → Rs 5,000/ })).toHaveCount(1);
  await expect(page.getByLabel("USD given")).toHaveValue("");

  // Its card in Tell it says so, and the charge is still open.
  await page.goto("/#Today");
  await page.getByTestId("helper-ask").getByRole("button", { name: "Open" }).click();
  await expect(change).toContainText("Saved");
  await expect(change.getByRole("button")).toHaveCount(0);
  await expect(tell.getByLabel("Spend · Free money").getByRole("button", { name: "Save" })).toBeVisible();
  await shot(page, "change-saved");
});

// SAB-203: a move the laptop read. It is sent the moves in already; when it does not notice, the phone does.
test("a move said twice: the laptop is told of the first, and the card says it is in already", async ({
  page,
  request,
}) => {
  await signInFreshToToday(page);
  await addPlaces(page, [
    ["Lotus Bank", "50,000"],
    ["Purse", "2,000"],
  ]);
  const { places } = (await (await page.request.get("/api/current")).json()) as {
    places: { id: string; name: string }[];
  };
  const [placeId, toPlaceId] = ["Lotus Bank", "Purse"].map((n) => places.find((p) => p.name === n)?.id);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  let tell = await openTell(page);
  const say = async (words: string) => {
    await tell.getByLabel("What happened").fill(words);
    await tell.getByRole("button", { name: "Read it" }).click();
    await expect(tell).toContainText("Reading it…");
  };
  const moved = (more: (t: Taken) => object) => (t: Taken) =>
    cards("Money moved.", [spend(t, "", 5000, { kind: "move", note: null, placeId, toPlaceId, ...more(t) })]);
  const card = tell.getByLabel("Move money");
  await say("of the 8000 in lotus 5000 now sits in my purse");
  const first = await laptop.answers(moved(() => ({})));
  expect(first.data.recent.filter((r) => r.kind === "move")).toEqual([]);
  await card.getByRole("button", { name: "Save" }).click();
  await expect(tell).toBeHidden();

  // It does not notice: the phone does.
  tell = await openTell(page);
  await say("of the 8000 in lotus 5000 now sits in my purse, as I said");
  const second = await laptop.answers(moved(() => ({})));
  expect(second.data.recent.filter((r) => r.kind === "move")).toMatchObject([
    { amountMinor: 500_000, placeId, toPlaceId, on: second.data.today },
  ]);
  const said = "Looks recorded already: Lotus Bank → Purse, Rs 5,000, today.";
  await expect(card).toContainText(said);
  await shot(page, "move-in-already-laptop");
  await tell.getByRole("button", { name: "Skip it" }).click();
  await expect(tell).toBeHidden();

  // It names it itself, the place it went into not read.
  tell = await openTell(page);
  await say("of the 8000 in lotus 5000 went somewhere");
  await laptop.answers(
    moved((t) => ({
      toPlaceId: null,
      unsure: ["toPlaceId"],
      sameAs: t.data.recent.find((r) => r.kind === "move")?.id,
    })),
  );
  await expect(card).toContainText(said);
});

// SAB-205: the laptop's cards wait too while Change has one's form open.
test("two cards from the laptop, Change on one: both back after Back, and the other still there after Save", async ({
  page,
  request,
}) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  const tell = await openTell(page);
  await tell.getByLabel("What happened").fill("split bill for the lights in 3 parts, 2 of them for later");
  await tell.getByRole("button", { name: "Read it" }).click();
  await laptop.answers((t) =>
    cards("Money in, and a bun.", [spend(t, "From Sam", 700, { kind: "income" }), spend(t, "Bun", 80)]),
  );
  const [income, bun] = [tell.getByRole("group").nth(0), tell.getByRole("group").nth(1)];
  await expect(income.getByRole("button")).toHaveText(["Save", "Change"]);

  // Back with nothing entered: as they were, with no word about the form.
  await income.getByRole("button", { name: "Change" }).click();
  await expect(page).toHaveURL(/#AddIncome$/);
  await page.getByRole("link", { name: "← Back" }).click();
  for (const c of [income, bun]) await expect(c.getByRole("button")).toHaveText(["Save", "Change"]);
  await expect(tell).not.toContainText("You opened its form");
  await expect(tell.getByRole("button", { name: "Save both" })).toBeVisible();

  // Entered on its page, then taken out with Undo, then entered from the card.
  await income.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Amount (LKR)").fill("700");
  await page.getByRole("button", { name: "Add income" }).click();
  await expect(income).toContainText("Saved");
  await expect(bun.getByRole("button")).toHaveText(["Save", "Change"]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(income.getByRole("button", { name: "Save" })).toBeVisible();
  await income.getByRole("button", { name: "Save" }).click();
  await expect(income).toContainText("Saved");

  // The spend sheet, saved: nothing is left.
  await bun.getByRole("button", { name: "Change" }).click();
  await page.getByRole("dialog", { name: "Add a spend" }).getByRole("button", { name: /^Save/ }).click();
  await expect(tell).toBeHidden();
  await expect(page.getByTestId("helper-ask")).toHaveCount(0);
  // Tell it is hidden from Change on, so the save may still be on its way.
  const now = async () =>
    (await (await page.request.get("/api/current")).json()) as {
      incomes: { amountMinor: number }[];
      spends: { amountMinor: number }[];
    };
  await expect.poll(async () => (await now()).spends.map((s) => s.amountMinor)).toEqual([8_000]);
  expect((await now()).incomes.filter((i) => i.amountMinor === 70_000)).toHaveLength(1);
});

// SAB-215: a spend the laptop read with no pot offers them too, and the tap is on this phone only.
test("the laptop's spend with no pot: a tap on its card picks one, before Save", async ({
  page,
  request,
}) => {
  await signInFreshToToday(page);
  const laptop = await laptopOf(page, request);
  await laptop.seen(null);
  await page.reload();
  let tell = await openTell(page);
  await tell.getByLabel("What happened").fill("set aside 5,000 for snacks this month");
  await tell.getByRole("button", { name: "Read it" }).click();
  await tell.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tell).toBeHidden();

  tell = await openTell(page);
  await tell
    .getByLabel("What happened")
    .fill("got back from the trip, hoppers was six fifty and we ate for 900 then paid 200 parking");
  await tell.getByRole("button", { name: "Read it" }).click();
  await laptop.answers((t) => cards("Two spends.", [spend(t, "Hoppers", 650), spend(t, "Parking", 200)]));
  const hoppers = tell.getByRole("group", { name: /^Spend · / }).filter({ hasText: "Hoppers" });
  await hoppers.getByRole("button", { name: "Snacks" }).click();
  await expect(hoppers).toHaveAccessibleName("Spend · Snacks");
  await tell.getByRole("button", { name: "Save both" }).click();
  await expect(tell).toBeHidden();
  const now = (await (await page.request.get("/api/current")).json()) as {
    pots: { id: string; name: string }[];
    spends: { note: string; potId: string | null }[];
  };
  const snacks = now.pots.find((p) => p.name === "Snacks")?.id;
  expect(Object.fromEntries(now.spends.map((s) => [s.note, s.potId]))).toEqual({
    Hoppers: snacks,
    Parking: null,
  });
});
