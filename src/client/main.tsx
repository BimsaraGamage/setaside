import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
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
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

keepFiles();
