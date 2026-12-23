import { expect, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: add a passkey, sign out, sign back in with it. Chromium only: it has a stand-in
// for the phone's own fingerprint or face check.
test("add a passkey, sign out, and sign in with it", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium has a stand-in passkey device");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await signInFreshToToday(page);
  const me = async () => (await page.request.get("/api/me")).json();
  const before = await me();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  const signIn = page.getByRole("region", { name: "Sign-in" });
  await signIn.getByRole("button", { name: "+ Add" }).click();
  await expect(signIn.getByRole("status")).toHaveText("Passkey added.");
  await signIn.getByRole("button", { name: "Sign out", exact: true }).click();

  const withPasskey = page.getByRole("button", { name: "Sign in with passkey" });
  await expect(withPasskey).toBeVisible();
  expect((await page.request.get("/api/me")).status()).toBe(401);
  await withPasskey.click();
  // Back in on the screen that was open.
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  expect((await me()).user.id).toBe(before.user.id);
});
