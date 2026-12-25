/** Set by vite.config.ts: changes with every build. */
declare const __BUILD_ID__: string;
/** Set by vite.config.ts: the release in package.json. */
declare const __APP_VERSION__: string;

interface Window {
  /** Set by the script in index.html when the page is about to load itself again. */
  setasideLoadsAgain?: boolean;
}
