import { expect, type Page } from "@playwright/test";

/** Signs in as the demo user and finishes first use when the demo user is new. */
export async function signInToToday(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in as demo user" }).click();
  await firstUseToToday(page);
}

/**
 * Signs in as a demo user of its own (item 11), for journeys that change the
 * whole cycle, and finishes first use.
 */
export async function signInFreshToToday(page: Page) {
  await signInFresh(page);
  await firstUseToToday(page);
}

/**
 * Signs in as a new demo user of its own and stops at first use's welcome. Signed in before the app is opened,
 * so it is opened once: a page reloaded right after it loads can leave Safari's service worker stuck in its
 * install (src/client/keep-files.ts), and the offline journeys then wait for it for ever (SAB-179).
 */
export async function signInFresh(page: Page) {
  const fresh = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const res = await page.request.post("/api/auth/demo/sign-in", { data: { fresh } });
  expect(res.ok()).toBe(true);
  await page.goto("/");
}

/** Finishes first use (Rs 90,000 held, pay day 25) when the user is new, then waits for Today. */
async function firstUseToToday(page: Page) {
  const welcome = page.getByRole("heading", { name: "Welcome to Setaside" });
  const allowance = page.getByTestId("allowance");
  await expect(welcome.or(allowance)).toBeVisible();
  if (await welcome.isVisible()) {
    await page.getByLabel("Spending currency").selectOption("LKR");
    await page.getByLabel("Usual pay day").selectOption("25");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByLabel("Amount (LKR)").fill("90,000");
    // Next salary day, then no bills and no pots.
    for (const heading of ["Next salary day", "Bills still to pay", "Pots"]) {
      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    }
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Start" }).click();
  }
  await expect(allowance).toBeVisible();
}

/**
 * Waits until the service worker is active, then loads the page once more: that load runs through it, so its
 * files are kept. (Waiting for this page to be taken over is not enough: a worker that turns active while the
 * page is reloading never takes that page over.)
 */
export async function keepForOffline(page: Page) {
  // e2e is type-checked without the DOM types: the little of navigator.serviceWorker used here.
  type Sw = { serviceWorker: { ready: Promise<unknown>; controller: unknown } };
  await page.evaluate(async () => {
    await (navigator as unknown as Sw).serviceWorker.ready;
  });
  await page.reload();
  await expect(
    page.getByTestId("allowance").or(page.getByRole("button", { name: /sign in/i })),
  ).toBeVisible();
  expect(await page.evaluate(() => Boolean((navigator as unknown as Sw).serviceWorker.controller))).toBe(
    true,
  );
}

/** On People, opens the person's slip when it is folded, then their first entry's page. */
export async function openPerson(page: Page, name: string) {
  const envelope = page.getByRole("button", { name: new RegExp(name) });
  // The page loads its people first; a settled person is under All settled.
  await expect(page.getByTestId(`person-owed-${name}`)).toBeAttached();
  if (!(await envelope.isVisible())) await page.getByText(/^All settled/).click();
  if ((await envelope.getAttribute("aria-expanded")) === "false") await envelope.click();
  await page.getByRole("region", { name, exact: true }).getByTestId("person-entry").first().click();
}

/** Adds places with what each holds, from Today and back to it. */
export async function addPlaces(page: Page, places: [name: string, holds: string][]) {
  const main = page.getByRole("navigation", { name: "Main" });
  await main.getByRole("link", { name: "Money" }).click();
  await page.getByRole("link", { name: /Where my money is/ }).click();
  for (const [name, holds] of places) {
    await page.getByRole("link", { name: /\+ Add (a|another) place/ }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("It holds now (LKR)").fill(holds);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toContainText(`${name} added`);
  }
  await page.getByRole("link", { name: "← Back" }).click();
  await main.getByRole("link", { name: "Today" }).click();
}

/** What Android does on Share › Setaside: a form POST of the text to the share target, as a page load. */
export async function shareFromPhone(page: Page, text: string) {
  // e2e is type-checked without the DOM types, so the page part is plain script text.
  await page.evaluate(`(() => {
    const form = document.createElement("form");
    form.method = "POST";
    form.action = "/api/share";
    form.enctype = "application/x-www-form-urlencoded";
    for (const [name, value] of [["title", ""], ["text", ${JSON.stringify(text)}]]) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.append(input);
    }
    document.body.append(form);
    form.submit();
  })()`);
}
