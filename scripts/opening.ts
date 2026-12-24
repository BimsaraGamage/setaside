/**
 * Moves the built style file's link from the page's head to the end of its body (SAB-175). In the head it holds
 * back everything, the opening screen too, until it has arrived; at the end of the body only what comes after
 * it. The app still draws only once its styles are in (src/client/main.tsx).
 */
export function stylesAfterOpening(html: string): string {
  const links = html.match(/[ \t]*<link rel="stylesheet"[^>]*>\n?/g) ?? [];
  if (!links.length) throw new Error("no style file in the built page");
  const rest = links.reduce((page, link) => page.replace(link, ""), html);
  return rest.replace(/[ \t]*<\/body>/, (end) => `${links.map((l) => `  ${l.trim()}\n`).join("")}${end}`);
}
