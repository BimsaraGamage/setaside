import { expect, test } from "@playwright/test";
import { keepForOffline, signInFreshToToday } from "./helpers";

// Journey: Share › Setaside (SAB-118). On the phone, a bank SMS shared into the installed app lands on
// the manifest's share target; the service worker keeps the text for a moment and opens the app, which
// reads it and opens the spend sheet filled in. Made-up shops and amounts only.

test.use({ serviceWorkers: "allow" });

/** What Android does on Share › Setaside: a form POST of the text to the share target, as a page load. */
async function shareFromPhone(page: import("@playwright/test").Page, text: string) {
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

test("share a bank SMS: the spend sheet opens filled in; shared again it says so", async ({ page }) => {
  const manifest = await (await page.request.get("/manifest.webmanifest")).json();
  expect(manifest.share_target).toMatchObject({ action: "/api/share", method: "POST" });

  await signInFreshToToday(page);
  await keepForOffline(page);

  await shareFromPhone(page, "Purchase at TEA HUT for LKR 450.00 on card ending #4321");
  // Shown first, read only on his tap: a web page could open the share target too.
  const card = page.getByTestId("shared-message");
  await expect(card).toContainText("Purchase at TEA HUT for LKR 450.00");
  expect((await (await page.request.get("/api/bank-asks")).json()).asks).toEqual([]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/share-card.png` });
  await card.getByRole("button", { name: "Read it" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByLabel("Note")).toHaveValue("Tea Hut");
  await expect(page).toHaveURL(/\/$/);
  // The text is gone from the phone as soon as it was read.
  expect(
    await page.evaluate(`caches.open("setaside-share").then((c) => c.match("/shared-text")).then(Boolean)`),
  ).toBe(false);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/share-sheet.png` });
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("spent-today")).toContainText("Spent Rs 450");

  // The same message again: already in, nothing to add.
  await shareFromPhone(page, "Purchase at TEA HUT for LKR 450.00 on card ending #4321");
  await page.getByTestId("shared-message").getByRole("button", { name: "Read it" }).click();
  await expect(page.getByText("That message is already in Setaside.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Not a payment.
  await shareFromPhone(page, "Your OTP is 482913. Do not share it.");
  await page.getByTestId("shared-message").getByRole("button", { name: "Read it" }).click();
  await expect(page.getByText("That message isn't a payment, so nothing was added.")).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/share-not-a-payment.png` });
});

test("a shared message ignored is never read or kept", async ({ page }) => {
  await signInFreshToToday(page);
  await keepForOffline(page);
  await shareFromPhone(page, "Purchase at CORNER BAKERY for LKR 820.00");
  await page.getByTestId("shared-message").getByRole("button", { name: "Ignore" }).click();
  await expect(page.getByTestId("shared-message")).toHaveCount(0);
  expect((await (await page.request.get("/api/bank-asks")).json()).asks).toEqual([]);
  expect(
    await page.evaluate(`caches.open("setaside-share").then((c) => c.match("/shared-text")).then(Boolean)`),
  ).toBe(false);
});

test("shared before the app's helper is installed: it says to share again", async ({ page }) => {
  await signInFreshToToday(page);
  await page.goto("/?shared=lost");
  await expect(
    page.getByText("Couldn't take that message. Open Setaside once, then share it again."),
  ).toBeVisible();
});
