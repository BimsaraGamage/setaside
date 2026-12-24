// Fails if a built icon's address does not come from its picture (SAB-174): phones that installed the app would
// keep the old icon. Run after `vite build`.
import { iconFaults } from "./icon-addresses.ts";

const faults = iconFaults("dist/client");
if (faults.length) {
  console.error("Icon addresses are wrong in the production build:\n" + faults.join("\n"));
  process.exit(1);
}
console.log("ok: every icon's address comes from its picture");
