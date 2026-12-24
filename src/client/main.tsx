import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { BrokenApp, Guard } from "./Broken";
import "./styles.css";
import { keepFiles } from "./keep-files";
import { startBack } from "./nav";
import { startTrail } from "./trail";
import { startUpdateCheck } from "./update";

startTrail();
startBack();
startUpdateCheck();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
const app = createRoot(root);
const draw = () =>
  app.render(
    <StrictMode>
      <Guard fallback={(retry) => <BrokenApp retry={retry} />}>
        <App />
      </Guard>
    </StrictMode>,
  );
// The style file comes after the opening screen (SAB-175), and Safari runs this code without waiting for it. The
// page's load event comes once it is in, or could not be had. Development has no such file.
const styles = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]');
if (styles && !styles.sheet && document.readyState !== "complete")
  window.addEventListener("load", draw, { once: true });
else draw();

keepFiles();
