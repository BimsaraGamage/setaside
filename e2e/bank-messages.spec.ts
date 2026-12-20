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
});
