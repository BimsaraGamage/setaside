// Setaside service worker (item 23, spec 11): keeps the app's files so the app opens with no connection.
// Served as /sw.js by the plugin in vite.config.ts, which fills in VERSION and FILES (the built files and
// public/; none in development, where files are kept as they are fetched). /api/* is never touched: the
// money data lives in the app's own saved copy (src/client/offline-copy.ts), not in this cache.

const VERSION = "__VERSION__";
const FILES = "__FILES__";
const CACHE = `setaside-${VERSION}`;
/** Every screen is the one page; it is kept under this name. */
const PAGE = "/";
const MANIFEST = "/manifest.webmanifest";
/** Wait this long for the network before opening the kept page instead (a very slow connection). */
const PAGE_WAIT_MS = 3000;
const kept = new Set(FILES);

// During a release (SAB-139): for a moment some servers still run the old version, and a server answers a file
// it does not have with the app's page and status 200. So a file is only taken when it is not a page, and a
// page only when every built file it names can be had; until then it is asked for again.
/** Waits between tries while installing (nobody waits for it) and while opening (someone does). */
const INSTALL_WAITS_MS = [1000, 2000, 4000, 8000, 15000];
const OPEN_WAITS_MS = [300, 700, 1500];

const isPage = (res) => (res.headers.get("content-type") ?? "").includes("text/html");
const isFile = (res) => res.ok && !isPage(res);
/** Built files carry a hash of their content in the name: one name is always the same file. */
const isBuilt = (path) => path.startsWith("/assets/");
/** The built files a page loads. */
const named = (html) => [...html.matchAll(/\s(?:src|href)="(\/assets\/[^"?#]+)/g)].map((m) => m[1]);

/** Asks for a file or page until the answer is right; null when it never was. Throws with no connection. */
async function ask(path, right, waits) {
  for (const wait of [...waits, null]) {
    // "reload": never the browser's own saved answer, which may be the wrong one too.
    const res = await fetch(path, { cache: "reload" });
    if (await right(res)) return res;
    if (wait === null) return null;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** A built file from any release still kept (ignoreVary: module scripts send Origin; the file is the same). */
async function keptBuilt(path) {
  for (const key of await caches.keys()) {
    if (!key.startsWith("setaside-") || key === SHARE_CACHE) continue;
    const hit = await (await caches.open(key)).match(path, { ignoreVary: true });
    if (hit && isFile(hit)) return hit;
  }
  return null;
}

/** A built file: the kept copy, else from the server (then kept); null when the server does not have it. */
async function built(path) {
  const hit = await keptBuilt(path);
  if (hit) return hit;
  const res = await ask(path, isFile, OPEN_WAITS_MS);
  if (res) await (await caches.open(CACHE)).put(path, res.clone());
  return res;
}

/** True when every built file the page names is here. */
async function isWhole(res, find) {
  const files = await Promise.all(named(await res.clone().text()).map(find));
  return files.every(Boolean);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const mine = async (res) =>
        res.ok && isPage(res) && named(await res.clone().text()).every((path) => kept.has(path));
      // All of them first, then kept: a failed install (tried again on the next open) leaves nothing behind.
      const all = await Promise.all(
        [PAGE, ...FILES].map(async (path) => {
          const res = await ask(path, path === PAGE ? mine : isFile, INSTALL_WAITS_MS);
          if (!res) throw new Error(`not released yet: ${path}`);
          return [path, res];
        }),
      );
      const cache = await caches.open(CACHE);
      await Promise.all(all.map(([path, res]) => cache.put(path, res)));
    })(),
  );
});

// Takes over when a loaded page says so (src/client/keep-files.ts), or once no page of the old one is open.
self.addEventListener("message", (event) => {
  if (event.data === "take-over") event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter(
        (key) => key.startsWith("setaside-") && key !== CACHE && key !== SHARE_CACHE,
      );
      // The release before this one stays: a page of it may be open, or opening right now.
      for (const key of old.slice(0, -1)) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method === "POST" && url.origin === self.location.origin && url.pathname === SHARE_PATH) {
    event.respondWith(takeShare(request));
    return;
  }
  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  event.respondWith(request.mode === "navigate" ? page(request) : file(request, url));
});

// Share › Setaside (SAB-118): the manifest's share target posts the shared text to SHARE_PATH. It is
// answered here, never sent to the server: the text is kept for a moment in its own cache, and the app
// opens on "/?shared=1", reads it, deletes it and sends it to /api/bank-share with his sign-in. The only
// /api/ request this worker answers; the server's own answer to it (no worker yet) reads nothing.
const SHARE_PATH = "/api/share";
const SHARE_CACHE = "setaside-share";
const SHARED = "/shared-text";

async function takeShare(request) {
  const form = await request.formData().catch(() => null);
  // Messages apps put the message in "text"; some put it in "title". Never a link alone.
  const text = [form?.get("text"), form?.get("title")].find((v) => typeof v === "string" && v.trim());
  if (!text) return Response.redirect("/?shared=empty", 303);
  const cache = await caches.open(SHARE_CACHE);
  await cache.put(SHARED, new Response(text.slice(0, 1600), { headers: { "content-type": "text/plain" } }));
  return Response.redirect("/?shared=1", 303);
}

/**
 * The page: the network first (so a new release shows at once), with its built files made sure of before it is
 * shown. The kept page when there is no connection, or when the server does not have those files (yet).
 */
async function page(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(PAGE, { ignoreVary: true });
  const keptPage = hit && (await isWhole(hit, keptBuilt)) ? hit : null;
  const fresh = fetch(request).then(async (res) => {
    if (!res.ok || !isPage(res)) return res;
    const whole = await isWhole(res, built).catch(() => false);
    if (whole) await cache.put(PAGE, res.clone());
    // Not whole and nothing kept: the page looks after itself (the script in index.html).
    return whole || !keptPage ? res : keptPage;
  });
  if (!keptPage) return fresh;
  const slow = new Promise((resolve) => setTimeout(() => resolve(keptPage), PAGE_WAIT_MS));
  return Promise.race([fresh.catch(() => keptPage), slow]);
}

/**
 * Built files never change under one name: kept copy first. Anything else: network first, kept as a fallback.
 * The manifest too: a kept old one would hide a new app icon from an installed phone (SAB-174).
 */
async function file(request, url) {
  if (isBuilt(url.pathname)) {
    return (await built(url.pathname)) ?? new Response("Not found", { status: 404 });
  }
  const cache = await caches.open(CACHE);
  const found = await cache.match(request, { ignoreVary: true });
  const hit = found && isFile(found) ? found : null;
  if (hit && kept.has(url.pathname) && url.pathname !== MANIFEST) return hit;
  try {
    const res = await fetch(request);
    if (isFile(res)) await cache.put(request, res.clone());
    return res;
  } catch (error) {
    if (hit) return hit;
    throw error;
  }
}

// Phone notifications (item 26, spec 12): the cron's push is always shown as a visible notification
// (Safari stops pushes to a page that shows none). Tapping it opens Today, or brings the open app forward.
self.addEventListener("push", (event) => {
  let message = { title: "Setaside", body: "", url: "/" };
  try {
    message = { ...message, ...event.data?.json() };
  } catch {
    message.body = event.data?.text() ?? "";
  }
  // A bank message to add (SAB-119) gets its own notification with Add and Skip; a tap opens it to
  // change. Phones that show no buttons (iPhone) open it on a tap, where the same three choices are.
  const ask = message.ask;
  if (message.tag?.startsWith("told-")) {
    event.waitUntil(showTold(message));
    return;
  }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: message.tag ?? "setaside-reminders",
      data: { url: message.url, ask },
      ...(ask
        ? {
            actions: [
              ...(ask.canAdd ? [{ action: "add", title: "Add" }] : []),
              { action: "skip", title: "Skip" },
            ],
          }
        : {}),
    }),
  );
});

/**
 * The laptop's answer to Tell it (SAB-189). With the app on the screen it shows there by itself: the alert is
 * then silent and goes at once (a push must always show one).
 */
async function showTold({ title, body, url, tag }) {
  const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const seen = open.some((c) => c.visibilityState === "visible");
  const icon = "/icon-192.png";
  await self.registration.showNotification(title, {
    body,
    icon,
    badge: icon,
    tag,
    data: { url },
    silent: seen,
  });
  if (seen) for (const n of await self.registration.getNotifications({ tag })) n.close();
}

/** The answer being sent: the next waits for it, so Add on two notifications of one payment sees the first. */
let answering = Promise.resolve();

/**
 * Add or Skip pressed on a bank message (SAB-119): sent straight from here, with his sign-in cookie. The
 * notification may be old: when the message is no longer asked (he typed the spend in since, SAB-192), or
 * looks recorded already (the bank wrote twice about one payment, SAB-193), Add saves nothing and says so,
 * or it would count twice.
 */
function answerAsk(action, ask, url) {
  answering = answering.then(() => sendAnswer(action, ask, url)).catch(() => undefined);
  return answering;
}

async function sendAnswer(action, ask, url) {
  const send = (path, body) =>
    fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const say = (title, body, to) =>
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: `ask-${ask.eventId}`,
      data: { url: to },
    });
  try {
    if (action === "add") {
      const open = await fetch("/api/bank-asks", { credentials: "same-origin" });
      if (open.ok) {
        const now = (await open.json()).asks.find((a) => a.eventId === ask.eventId);
        if (!now || now.looksRecorded) {
          const why = now
            ? "It looks recorded already. Tap to check, or to add it again."
            : "It looks recorded already, or you skipped it. Tap to check.";
          await say("Not added again", why, "/");
          return;
        }
      }
    }
    const res =
      action === "add"
        ? await send("/api/spends", ask.spend)
        : await send(`/api/day-check/${ask.eventId}/mark`, { mark: "not_needed" });
    // Already added (pressed in the app too) answers 200; anything else, offer to do it in the app.
    if (res.ok) return;
  } catch {
    // No signal: the same note below, so it is not lost.
  }
  await say(action === "add" ? "Couldn't add it" : "Couldn't skip it", "Tap to do it in Setaside.", url);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/", self.location.origin).href;
  const ask = event.notification.data?.ask;
  if (ask && (event.action === "add" || event.action === "skip")) {
    event.waitUntil(answerAsk(event.action, ask, url));
    return;
  }
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const app = open.find((c) => new URL(c.url).origin === self.location.origin);
      if (app) {
        await app.focus();
        if ("navigate" in app) await app.navigate(url).catch(() => null);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
