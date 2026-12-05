import { screenOf } from "./trail";

/**
 * Where "← Back" goes (SAB-97): the screen the user came from inside the app, else the page's usual parent.
 *
 * The app keeps its own list of the screens walked since the last tab, never the browser's history: that can
 * hold old pages of this app or other sites. A tab starts the list again; coming back to a screen already on
 * the list cuts it there, so going round in a loop never leaves a trail of old screens to step back through.
 */

const TABS = ["Today", "Plan", "Money", "Past", "Settings"];
const KEY = "setaside-back";
const MOST = 30;
// Plain indexing, not `.at()`: older iPhones (Safari before 15.4) do not have it.

/** The list after moving to `screen`. */
export function walked(list: readonly string[], screen: string): string[] {
  if (TABS.includes(screen)) return [screen];
  const at = list.lastIndexOf(screen);
  if (at >= 0) return list.slice(0, at + 1);
  return [...list, screen].slice(-MOST);
}

const here = () => screenOf(window.location.hash);

/** The list kept for this tab of the browser, if it ends on the screen shown now (a reload keeps it). */
function saved(): string[] {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (Array.isArray(raw) && raw.every((s) => typeof s === "string") && raw[raw.length - 1] === here()) {
      return raw.slice(-MOST);
    }
  } catch {
    // Unreadable or no session storage: start from this screen.
  }
  return [here()];
}

let list: string[] = [];
let started = false;

/** Starts keeping the list: once, when the app starts (`main.tsx`), before the app listens for screens. */
export function startBack() {
  if (started) return;
  started = true;
  list = saved();
  window.addEventListener("hashchange", () => keep(walked(list, here())));
}

function keep(next: string[]) {
  list = next;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // No session storage: Back still works until a reload.
  }
}

/** The screen Back goes to: the one before this on the list, else `parent`. */
export function backTo(parent: string): string {
  return list.length >= 2 && list[list.length - 1] === here() ? (list[list.length - 2] as string) : parent;
}

/** Goes back, as "← Back" would (after saving or deleting on a page). */
export function goBack(parent: string) {
  window.location.hash = backTo(parent);
}

/**
 * Moves on to `screen` after a page saved: the page is taken off the list first, so Back from `screen` never
 * opens the used form again (Split a bill from Today → People; Back goes to Today).
 */
export function moveOn(screen: string) {
  keep(walked(list.slice(0, -1), screen));
  window.location.hash = screen;
}

/** "← Back": to the screen the user came from inside the app, else to `parent` (a screen, without "#"). */
export function BackLink({ parent }: { parent: string }) {
  return (
    <a className="btn ghost link" href={`#${backTo(parent)}`}>
      ← Back
    </a>
  );
}
