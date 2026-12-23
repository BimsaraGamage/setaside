import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { BrokenApp, Guard } from "./Broken";
import "./styles.css";
import { startBack } from "./nav";
import { startTrail } from "./trail";
import { startUpdateCheck } from "./update";

startTrail();
startBack();
startUpdateCheck();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <Guard fallback={(retry) => <BrokenApp retry={retry} />}>
      <App />
    </Guard>
  </StrictMode>,
);

// Keeps the app's files so it opens with no connection (item 23, spec 11).
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Not kept for offline this time; the app still works online.
    });
  });
}
