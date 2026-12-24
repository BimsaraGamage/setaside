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
const SPOTS_KEY = "setaside-spots";
const MOST = 30;
/** How long a page still loading is held at the spot he left. */
const HOLD_MS = 3000;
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
/** The list as it was for the screen shown now: `moveOn` changes `list` before its screen opens. */
let shown: string[] = [];
let started = false;

/** How far down each screen was when he left it (SAB-145). */
let spots: Record<string, number> = {};
/** Where the screen just opened starts; null once it is there. */
let startAt: number | null = null;
let letGo = () => {};

function savedSpots(): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(SPOTS_KEY) ?? "null");
    if (raw && typeof raw === "object") return raw as Record<string, number>;
  } catch {
    // Unreadable or no session storage: every screen starts at the top.
  }
  return {};
}

/** Marks this step of the browser's history as opened, so the browser's own Back to it can be told from a new visit. */
function markOpened() {
  window.history.replaceState({ ...window.history.state, opened: true }, "");
}

/** A new screen starts at the top; one he comes back to, by "← Back" or the browser's, where he left it. */
function noteSpot(from: string | undefined) {
  if (from !== undefined) spots[from] = window.scrollY;
  const back = window.history.state?.opened === true || shown.slice(0, -1).includes(here());
  startAt = back ? (spots[here()] ?? 0) : 0;
  markOpened();
  try {
    sessionStorage.setItem(SPOTS_KEY, JSON.stringify(spots));
  } catch {
    // No session storage: the spots last until a reload.
  }
}

/** Scrolls the screen just opened to its start. Called once it is drawn (`App.tsx`). */
export function showSpot() {
  if (startAt === null) return;
  const y = startAt;
  startAt = null;
  letGo();
  window.scrollTo(0, y);
  if (y === 0) return;
  // Parts that load again (Past's list, Settings) come in after: the page may still be too short, or be moved by
  // the browser as they come. Held there as it grows, until he touches it or time is up.
  const grows = new ResizeObserver(() => window.scrollTo(0, y));
  const events = ["pointerdown", "touchstart", "wheel", "keydown"];
  const stop = () => letGo();
  const timer = setTimeout(stop, HOLD_MS);
  letGo = () => {
    letGo = () => {};
    grows.disconnect();
    clearTimeout(timer);
    for (const e of events) window.removeEventListener(e, stop);
  };
  for (const e of events) window.addEventListener(e, stop, { passive: true });
  grows.observe(document.body);
}

/** Starts keeping the list: once, when the app starts (`main.tsx`), before the app listens for screens. */
export function startBack() {
  if (started) return;
  started = true;
  list = saved();
  shown = list;
  spots = savedSpots();
  // The browser would scroll before the screen is drawn; only a reload is left to it.
  window.history.scrollRestoration = "manual";
  window.addEventListener("pagehide", () => {
    window.history.scrollRestoration = "auto";
  });
  window.addEventListener("pageshow", () => {
    window.history.scrollRestoration = "manual";
  });
  markOpened();
  window.addEventListener("hashchange", () => {
    noteSpot(shown[shown.length - 1]);
    keep(walked(list, here()));
    shown = list;
  });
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
    <a className="btn ghost link back" href={`#${backTo(parent)}`} aria-label="← Back">
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M14 6l-6 6 6 6" />
      </svg>
      Back
    </a>
  );
}
