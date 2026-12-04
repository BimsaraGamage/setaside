/**
 * An open app follows a new release (SAB-92, spec 11). The page is fetched network first, but an app kept open
 * (a home-screen app in memory, a tab) never fetches it again, so it would run the old code until closed.
 * Every API answer carries the server's build (`x-setaside-build`); when it is newer than this page's, the app
 * reloads itself the moment it comes back to the front with nothing being typed, or else shows "New version"
 * with an Update button. Unsent items live in the phone's storage (unsent.ts), so a reload loses none.
 */
import { useSyncExternalStore } from "react";

export const BUILD_HEADER = "x-setaside-build";
/** The build a reload was already tried for: one try per build, so a slow network never loops. */
const TRIED = "setaside-update-tried";
/** Coming back to the front checks at most this often. */
const CHECK_EVERY_MS = 60_000;

let newer: string | null = null;
const listeners = new Set<() => void>();

/** True when the server's build is newer than this page's (builds are build times, so larger is newer). */
export function isNewer(served: string | null, mine: string = __BUILD_ID__): boolean {
  if (!served) return false;
  const s = Number(served);
  const m = Number(mine);
  return Number.isFinite(s) && Number.isFinite(m) && s > m;
}

/** Reads the server's build off an answer; a newer one shows the Update bar. */
export function noteServed(res: Response) {
  const served = res.headers.get(BUILD_HEADER);
  if (!isNewer(served) || served === newer) return;
  newer = served;
  for (const l of listeners) l();
}

/** Nothing on screen that a reload would lose: no sheet, no page with a form, no field on screen. */
function safeToReload(): boolean {
  return !document.querySelector(
    '[role="dialog"], main.page, main.first-use, textarea, select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
  );
}

function tried(): string | null {
  try {
    return sessionStorage.getItem(TRIED);
  } catch {
    return null;
  }
}

/** Loads the new release: the service worker looks for its new files first (briefly), then the page reloads. */
export async function update() {
  try {
    if (newer) sessionStorage.setItem(TRIED, newer);
  } catch {
    // No session storage: the reload still happens.
  }
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await Promise.race([reg.update(), new Promise((r) => setTimeout(r, 3000))]);
  } catch {
    // No new worker this time; the page itself is fetched network first anyway.
  }
  window.location.reload();
}

let lastCheck = 0; // The first time back always checks.

/** Back to the front: ask the server's build, and reload at once when it is newer and nothing is in hand. */
async function check() {
  if (document.visibilityState !== "visible" || Date.now() - lastCheck < CHECK_EVERY_MS) return;
  lastCheck = Date.now();
  try {
    noteServed(await fetch("/api/health", { cache: "no-store" }));
  } catch {
    return; // Offline: nothing to update to.
  }
  if (newer && newer !== tried() && safeToReload()) await update();
}

let started = false;

/** Starts watching for new releases: once, when the app starts (`main.tsx`). */
export function startUpdateCheck() {
  if (started) return;
  started = true;
  document.addEventListener("visibilitychange", () => {
    check();
  });
}

/** True once a newer release is live (shows the Update bar). */
export function useNewVersion(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => newer !== null,
  );
}
