// Setaside service worker (item 23, spec 11): keeps the app's files so the app opens with no connection.
// Served as /sw.js by the plugin in vite.config.ts, which fills in VERSION and FILES (the built files and
// public/; none in development, where files are kept as they are fetched). /api/* is never touched: the
// money data lives in the app's own saved copy (src/client/offline-copy.ts), not in this cache.

const VERSION = "__VERSION__";
const FILES = "__FILES__";
const CACHE = `setaside-${VERSION}`;
/** Every screen is the one page; it is kept under this name. */
const PAGE = "/";
/** Wait this long for the network before opening the kept page instead (a very slow connection). */
const PAGE_WAIT_MS = 3000;
const kept = new Set(FILES);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll([PAGE, ...FILES]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("setaside-") && key !== CACHE && key !== SHARE_CACHE) await caches.delete(key);
      }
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

/** The page: the network first (so a new release shows at once), the kept page when there is none. */
async function page(request) {
  const cache = await caches.open(CACHE);
  const fresh = fetch(request).then(async (res) => {
    if (res.ok && (res.headers.get("content-type") ?? "").includes("text/html")) {
      await cache.put(PAGE, res.clone());
    }
    return res;
  });
  const keptPage = await cache.match(PAGE, { ignoreVary: true });
  if (!keptPage) return fresh;
  const slow = new Promise((resolve) => setTimeout(() => resolve(keptPage), PAGE_WAIT_MS));
  return Promise.race([fresh.catch(() => keptPage), slow]);
}

/** Built files never change under one name: kept copy first. Anything else: network first, kept as a fallback. */
async function file(request, url) {
  const cache = await caches.open(CACHE);
  // ignoreVary: module scripts send Origin and some servers answer "Vary: Origin"; the file is the same.
  const hit = await cache.match(request, { ignoreVary: true });
  if (hit && kept.has(url.pathname)) return hit;
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put(request, res.clone());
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

/** Add or Skip pressed on a bank message (SAB-119): sent straight from here, with his sign-in cookie. */
async function answerAsk(action, ask, url) {
  const send = (path, body) =>
    fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const res =
      action === "add"
        ? await send("/api/spends", ask.spend)
        : await send(`/api/day-check/${ask.eventId}/mark`, { mark: "not_needed" });
    // Already added (pressed in the app too) answers 200; anything else, offer to do it in the app.
    if (res.ok) return;
  } catch {
    // No signal: the same note below, so it is not lost.
  }
  await self.registration.showNotification(action === "add" ? "Couldn't add it" : "Couldn't skip it", {
    body: "Tap to do it in Setaside.",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: `ask-${ask.eventId}`,
    data: { url },
  });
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
