import { expect, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: bank messages to add (SAB-119). The phone's SMS forwarder posts each bank SMS with an agent
// key; Today lists the ones not in Setaside yet, each with Add (as it is), Change and Skip; a tap on
// the phone notification opens the spend sheet filled in. Made-up shops and amounts only.

test.use({ serviceWorkers: "allow" });

test("bank messages: add as it is, change, skip, and the notification's buttons", async ({
  page,
  context,
  browserName,
}) => {
  await signInFreshToToday(page);
  const made = await page.request.post("/api/agent-keys", { data: { name: "Phone" } });
  const { key } = await made.json();
  const sms = (text: string) =>
    page.request.post("/api/agent/sms", {
      headers: { authorization: `Bearer ${key}` },
      data: { from: "LOTUSBANK", text, sentStamp: Date.now(), receivedStamp: Date.now(), sim: "sim1" },
    });
  expect((await sms("Purchase at TEA HUT for LKR 450.00 on card ending #4321")).status()).toBe(201);
  expect((await sms("LKR 1,200.00 debited from A/C xx12 at GREEN LEAF STORES")).status()).toBe(201);
  // Money in is not asked.
  expect((await sms("Your A/C xx12 has been credited with LKR 9,000.00")).status()).toBe(200);

  await page.reload();
  const card = page.getByTestId("bank-asks");
  await expect(card.getByRole("heading")).toHaveText("2 bank messages to add");
  const rows = card.getByTestId("bank-ask");
  await expect(rows.nth(0)).toContainText("Green Leaf Stores");
  await expect(rows.nth(1)).toContainText("Tea Hut");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bank-asks.png` });

  // Add as it is: saved as today's spend, no longer asked.
  await rows.nth(1).getByRole("button", { name: "Add" }).click();
  await expect(card.getByRole("heading")).toHaveText("1 bank message to add");
  await expect(page.getByTestId("spent-today")).toContainText("Spent Rs 450");

  // Change: the spend sheet, filled in; saved with a new note, no longer asked.
  await rows.nth(0).getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByLabel("Note")).toHaveValue("Green Leaf Stores");
  await sheet.getByLabel("Note").fill("Groceries");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bank-ask-change.png` });
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("spent-today")).toContainText("Spent Rs 1,650");

  // Skip: gone, nothing saved.
  await sms("Purchase at BOOK NOOK for LKR 990.00 approved");
  await page.reload();
  await card.getByRole("button", { name: "Skip" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("spent-today")).toContainText("Spent Rs 1,650");

  // The notification's tap: "/?ask=<id>" opens the sheet filled in.
  await sms("Purchase at CORNER BAKERY for LKR 320.00 approved");
  const { asks } = await (await page.request.get("/api/bank-asks")).json();
  await page.goto(`/?ask=${asks[0].eventId}`);
  await expect(page.getByRole("dialog").getByLabel("Note")).toHaveValue("Corner Bakery");
  expect(new URL(page.url()).search).toBe("");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("spent-today")).toContainText("Spent Rs 1,970");

  // The phone notification shows Add and Skip; Add saves it from the worker (Chromium: push through dev tools).
  if (browserName !== "chromium") return;
  await context.grantPermissions(["notifications"]);
  await sms("Purchase at TEA HUT for LKR 150.00 approved");
  const { asks: open } = await (await page.request.get("/api/bank-asks")).json();
  type Reg = { scope: string };
  type Sw = { serviceWorker: { ready: Promise<Reg> } };
  await page.evaluate(async () => (await (navigator as unknown as Sw).serviceWorker.ready).scope);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    const g = globalThis as unknown as {
      shown: unknown[];
      registration: { showNotification: (t: string, o: unknown) => Promise<void> };
    };
    g.shown = [];
    const real = g.registration.showNotification.bind(g.registration);
    g.registration.showNotification = (title, options) => {
      g.shown.push({ title, options });
      return real(title, options).catch(() => undefined);
    };
  });
  const cdp = await context.newCDPSession(page);
  const registrations = new Promise<{ registrationId: string }[]>((resolve) =>
    cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => resolve(e.registrations)),
  );
  await cdp.send("ServiceWorker.enable");
  const [reg] = await registrations;
  const ask = open[0];
  await cdp.send("ServiceWorker.deliverPushMessage", {
    origin: new URL(page.url()).origin,
    registrationId: reg?.registrationId ?? "",
    data: JSON.stringify({
      title: "Rs 150.00 · Tea Hut?",
      body: "x",
      url: `/?ask=${ask.eventId}`,
      tag: `ask-${ask.eventId}`,
      ask,
    }),
  });
  type Shown = { title: string; options: { tag: string; actions: { action: string }[] } };
  await expect
    .poll(() =>
      worker.evaluate(() =>
        (globalThis as unknown as { shown: Shown[] }).shown.map((n) => ({
          tag: n.options.tag,
          actions: n.options.actions.map((a) => a.action),
        })),
      ),
    )
    .toEqual([{ tag: `ask-${ask.eventId}`, actions: ["add", "skip"] }]);
  // Add pressed: the worker saves the spend with his sign-in.
  await worker.evaluate(
    (a) =>
      (globalThis as unknown as { answerAsk: (x: string, y: unknown, u: string) => Promise<void> }).answerAsk(
        "add",
        a,
        "/",
      ),
    ask,
  );
  const { asks: left } = await (await page.request.get("/api/bank-asks")).json();
  expect(left).toEqual([]);

  // Typed in by hand after the notification came: its Add saves nothing more, and says so (SAB-192).
  await sms("Purchase at JUICE BAR for LKR 260.00 approved");
  const { asks: late } = await (await page.request.get("/api/bank-asks")).json();
  const { spend } = late[0];
  await page.request.post("/api/spends", {
    data: { id: crypto.randomUUID(), spentOn: spend.spentOn, amountMinor: 26000, note: "Juice" },
  });
  await worker.evaluate(
    (a) =>
      (globalThis as unknown as { answerAsk: (x: string, y: unknown, u: string) => Promise<void> }).answerAsk(
        "add",
        a,
        "/",
      ),
    late[0],
  );
  const { spends } = await (await page.request.get("/api/current")).json();
  expect(spends.filter((s: { amountMinor: number }) => s.amountMinor === 26000)).toHaveLength(1);
  const titles = await worker.evaluate(() =>
    (globalThis as unknown as { shown: Shown[] }).shown.map((n) => n.title),
  );
  expect(titles.at(-1)).toBe("Not added again");

  // The bank writes twice about one payment, and Add is pressed on both notifications, the second before
  // the first is saved: one spend, the other says so and stays on Today to look at (SAB-193).
  await sms("Purchase at PALM CAFE for LKR 370.00 approved");
  await sms("LKR 370.00 debited from A/C xx12 at PALM CAFE");
  const { asks: twice } = await (await page.request.get("/api/bank-asks")).json();
  expect(twice).toHaveLength(2);
  await worker.evaluate(async (both) => {
    const { answerAsk } = globalThis as unknown as {
      answerAsk: (x: string, y: unknown, u: string) => Promise<void>;
    };
    await Promise.all(both.map((a) => answerAsk("add", a, "/")));
  }, twice as unknown[]);
  const { spends: after } = await (await page.request.get("/api/current")).json();
  expect(after.filter((s: { amountMinor: number }) => s.amountMinor === 37000)).toHaveLength(1);
  const said = await worker.evaluate(() =>
    (globalThis as unknown as { shown: { title: string; options: { body: string } }[] }).shown.map((n) => [
      n.title,
      n.options.body,
    ]),
  );
  expect(said.at(-1)).toEqual([
    "Not added again",
    "It looks recorded already. Tap to check, or to add it again.",
  ]);
  await page.goto("/");
  const row = page.getByTestId("bank-ask");
  await expect(row).toContainText("Looks recorded already: Palm Cafe, Rs 370");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bank-ask-twice.png` });
  await expect(row.getByRole("button")).toHaveText(["Skip it", "Add it again"]);
});

test("a bank message that looks recorded already names that entry, with Skip first (SAB-192)", async ({
  page,
}) => {
  await signInFreshToToday(page);
  const made = await page.request.post("/api/agent-keys", { data: { name: "Phone" } });
  const { key } = await made.json();
  const sms = (text: string) =>
    page.request.post("/api/agent/sms", {
      headers: { authorization: `Bearer ${key}` },
      data: { from: "LOTUSBANK", text, sentStamp: Date.now(), receivedStamp: Date.now(), sim: "sim1" },
    });
  const card = page.getByTestId("bank-asks");
  const row = card.getByTestId("bank-ask");

  // The bank writes twice about one payment. Nothing is in yet: both are plain.
  await sms("Purchase at TEA HUT for LKR 450.00 on card ending #4321");
  await sms("LKR 450.00 debited from A/C xx12 at TEA HUT");
  await page.reload();
  await expect(row).toHaveCount(2);
  await expect(card.getByText("Looks recorded already:")).toHaveCount(0);

  // One is added: the other names it, Skip first; Change is not offered.
  await row.nth(0).getByRole("button", { name: "Add" }).click();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/Looks recorded already: Tea Hut, Rs 450, today \d\d:\d\d\./);
  await expect(row.getByRole("button")).toHaveText(["Skip it", "Add it again"]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bank-ask-again.png` });
  await row.getByRole("button", { name: "Skip it" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("spent-today")).toContainText("Spent Rs 450");

  // A second real one: Add it again saves it.
  await sms("Purchase at TEA HUT for LKR 450.00 approved");
  await page.reload();
  await row.getByRole("button", { name: "Add it again" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("spent-today")).toContainText("Spent Rs 900");

  // Another shop's payment says nothing.
  await sms("Purchase at BOOK NOOK for LKR 990.00 approved");
  await page.reload();
  await expect(row).toContainText("Book Nook");
  await expect(row.getByRole("button")).toHaveText(["Add", "Change", "Skip"]);
});
