import { expect, type Page, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: opening the app (SAB-175). One picture from the first moment to Today; nothing jumps on the way.

const picture = (page: Page) => page.locator("#opening svg");
/** Which element it is and since when its note moves: both the same as long as it never went away. */
const mark = (page: Page) =>
  page.evaluate(`(() => {
    const el = document.getElementById("opening");
    el.seen ??= Math.random();
    return [el.seen, ...el.getAnimations({ subtree: true }).map((a) => a.startTime)];
  })()`);

/** An animation has no start time until its first frame is drawn, which a busy computer does late (SAB-177). */
const started = (page: Page) =>
  page.evaluate(`Promise.all(
    document.getElementById("opening").getAnimations({ subtree: true }).map((a) => a.ready),
  ).then((all) => all.length)`);

/** Holds every answer to `url` until the returned function is called. */
async function hold(page: Page, url: string) {
  let go = () => {};
  const held = new Promise<void>((r) => {
    go = r;
  });
  await page.route(url, async (route) => {
    await held;
    await route.continue();
  });
  return go;
}

test("the same picture stays, unmoved, until Today is there", async ({ page }) => {
  await signInFreshToToday(page);
  await expect(picture(page)).toBeHidden();
  const code = await hold(page, "**/src/client/main.tsx*");
  const session = await hold(page, "**/api/auth/get-session*");
  const current = await hold(page, "**/api/current");

  // Before any of the app's code or styles.
  await page.reload({ waitUntil: "commit" });
  await expect(picture(page)).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Loading…");
  const box = await picture(page).boundingBox();
  // The words and the note.
  expect(await started(page)).toBe(2);
  const first = await mark(page);
  const { width, height } = page.viewportSize() as { width: number; height: number };
  expect(box).toEqual({ x: width / 2 - 96, y: height / 2 - 96, width: 192, height: 192 });

  // The sign-in is being checked.
  const checking = page.waitForRequest("**/api/auth/get-session*");
  code();
  await checking;
  await expect(page.locator("#root main")).toBeAttached();
  await expect(picture(page)).toBeVisible();
  expect(await picture(page).boundingBox()).toEqual(box);
  expect(await mark(page)).toEqual(first);

  // The numbers are loading.
  const loading = page.waitForRequest("**/api/current");
  session();
  await loading;
  await expect(picture(page)).toBeVisible();
  expect(await picture(page).boundingBox()).toEqual(box);
  expect(await mark(page)).toEqual(first);

  current();
  await expect(page.getByTestId("allowance")).toBeVisible();
  await expect(picture(page)).toBeHidden();
});

test("couldn't load: the picture stays, Try again fits a small phone and works", async ({ page }) => {
  await signInFreshToToday(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route("**/api/current", (route) => route.fulfill({ status: 500, json: { error: "made_up" } }));
  await page.evaluate("localStorage.removeItem('setaside.copy')");
  await page.reload();
  await expect(page.getByText("Couldn't load.")).toBeVisible();
  await expect(page.getByText("Loading…")).toBeHidden();
  await expect(picture(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeInViewport({ ratio: 1 });
  await page.unroute("**/api/current");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("allowance")).toBeVisible();
  await expect(picture(page)).toBeHidden();
});

test("with reduced motion nothing moves", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await hold(page, "**/api/auth/get-session*");
  await page.goto("/");
  await expect(picture(page)).toBeVisible();
  await expect(page.getByText("Loading…")).toBeVisible();
  expect(
    await page.evaluate('document.getElementById("opening").getAnimations({ subtree: true }).length'),
  ).toBe(0);
});

test("signed out, the sign-in page takes its place", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in as demo user" })).toBeVisible();
  await expect(picture(page)).toBeHidden();
});
