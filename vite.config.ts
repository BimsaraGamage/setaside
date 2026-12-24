import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { appIcons, withIconAddresses } from "./scripts/icon-addresses";
import { stylesAfterOpening } from "./scripts/opening";

/**
 * Changes with every build: a phone's saved copy from another build is not used (src/client/offline-copy.ts),
 * and the Worker names it on every answer so an open app sees a newer release (SAB-92). This file is loaded
 * more than once per build (the Worker's build loads it again), so the first load's time is kept for all.
 */
process.env.SETASIDE_BUILD_ID ??= String(Date.now());
const buildId = process.env.SETASIDE_BUILD_ID;
/** The release, sent with feedback (ticket SAB-55). */
const appVersion: string = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "package.json"), "utf8"),
).version;

export default defineConfig({
  plugins: [serviceWorker(), openingFirst(), react(), cloudflare()],
  define: { __BUILD_ID__: JSON.stringify(buildId), __APP_VERSION__: JSON.stringify(appVersion) },
});

/**
 * The service worker (item 23, spec 11) as /sw.js: src/service-worker.js with the files it keeps filled in.
 * A build lists every built file and public/ file; development lists none and keeps files as they load.
 * A build also gives the app icons an address made from their picture (scripts/icon-addresses.ts, SAB-174).
 */
function serviceWorker(): Plugin {
  const source = path.join(import.meta.dirname, "src/service-worker.js");
  const fill = (version: string, files: string[]) =>
    readFileSync(source, "utf8")
      .replace('"__VERSION__"', JSON.stringify(version))
      .replace('"__FILES__"', JSON.stringify(files));
  let publicDir = "";
  let building = false;
  return {
    name: "setaside-service-worker",
    configResolved(config) {
      publicDir = config.publicDir;
      building = config.command === "build";
    },
    transformIndexHtml: (html) => (building ? withIconAddresses(html, appIcons(publicDir)) : html),
    configureServer(server) {
      const version = `dev-${buildId}`;
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/sw.js") return next();
        res.setHeader("content-type", "text/javascript");
        res.setHeader("cache-control", "no-cache");
        res.end(fill(version, []));
      });
    },
    generateBundle(_options, bundle) {
      if (this.environment.name !== "client") return;
      const publicFiles = publicDir ? readdirSync(publicDir) : [];
      const icons = appIcons(publicDir);
      for (const { name, picture } of icons)
        this.emitFile({ type: "asset", fileName: name, source: picture });
      const manifest = "manifest.webmanifest";
      this.emitFile({
        type: "asset",
        fileName: manifest,
        source: withIconAddresses(readFileSync(path.join(publicDir, manifest), "utf8"), icons),
      });
      // Not kept: the plain icon addresses (only for phones that still ask for them) and the icons' drawing.
      const plain = new Set(["icon.svg", ...icons.map((icon) => icon.plain)]);
      const files = [...Object.keys(bundle), ...icons.map((icon) => icon.name), ...publicFiles]
        .filter((f) => f !== "index.html" && !plain.has(f) && !f.startsWith(".") && !f.endsWith(".map"))
        .map((f) => `/${f}`);
      const hash = createHash("sha256");
      for (const f of Object.keys(bundle).sort()) hash.update(f);
      for (const f of publicFiles.sort()) hash.update(f).update(readFileSync(path.join(publicDir, f)));
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: withIconAddresses(fill(hash.digest("hex").slice(0, 12), files), icons),
      });
    },
  };
}

/** The built page shows its opening screen without waiting for the app's styles (SAB-175). */
function openingFirst(): Plugin {
  return {
    name: "setaside-opening-first",
    apply: "build",
    transformIndexHtml: { order: "post", handler: stylesAfterOpening },
  };
}
