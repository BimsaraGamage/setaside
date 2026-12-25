/**
 * Keeps the app's files so it opens with no connection (item 23, spec 11). A new release's service worker takes
 * over only once a page has loaded (SAB-139): taking over while the old one is still answering an open stops
 * that answer, and the open hangs. (No imports here: e2e/open-during-release.spec.ts runs this file as it is.)
 *
 * A page about to load itself again (the script in index.html) does not start it: Safari installs a service
 * worker only once the page that asked for it has heard back (https://bugs.webkit.org/show_bug.cgi?id=215122).
 * Left just before that, the worker stays "installing" and nothing the app does gets it going (SAB-179).
 */
export function keepFiles() {
  if (!("serviceWorker" in navigator)) return;
  const takeOver = (worker: ServiceWorker | null) => worker?.postMessage("take-over");
  window.addEventListener("load", async () => {
    if (window.setasideLoadsAgain) return;
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      takeOver(reg.waiting);
      const follow = (worker: ServiceWorker | null) =>
        worker?.addEventListener("statechange", () => {
          // With none active (a first visit) it starts by itself.
          if (worker.state === "installed" && reg.active) takeOver(worker);
        });
      follow(reg.installing);
      reg.addEventListener("updatefound", () => follow(reg.installing));
    } catch {
      // Not kept for offline this time; the app still works online.
    }
  });
}
