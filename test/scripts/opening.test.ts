import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { stylesAfterOpening } from "../../scripts/opening";

// SAB-175: the opening screen is written out in index.html, so it can show before the app's files arrive.
const page = readFileSync("index.html", "utf8");
const css = readFileSync("src/client/styles.css", "utf8");
const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
const icon = readFileSync("public/icon.svg", "utf8");
const squash = (s: string) => s.replace(/\s+/g, " ").replaceAll('" />', '"/>');

/** A colour as styles.css has it: [light, dark] (its two :root blocks come first). */
const colour = (name: string) =>
  [...css.matchAll(new RegExp(`--${name}: (#\\w+);`, "g"))].slice(0, 2).map((m) => m[1]);

test("the opening screen has the app's own colours, light and dark", () => {
  const style = page.slice(page.indexOf("<style>"), page.indexOf("</style>"));
  expect([...style.matchAll(/background: (#\w+);/g)].map((m) => m[1])).toEqual(colour("bg"));
  expect([...style.matchAll(/ color: (#\w+);/g)].map((m) => m[1])).toEqual(colour("mute"));
});

test("Android's opening screen, just before it, has the same colour", () => {
  expect(manifest.background_color).toBe(colour("bg")[0]);
});

test("its picture is the app icon", () => {
  const shapes = squash(icon).match(/<(rect|path) [^>]*>/g) ?? [];
  expect(shapes).toHaveLength(5);
  // The first is the icon's square ground; here it is a circle in the same colour.
  for (const shape of shapes.slice(1)) expect(squash(page)).toContain(shape);
  expect(page).toContain(`r="228" fill="${/fill="(#\w+)"/.exec(shapes[0] as string)?.[1]}"`);
});

test("the built page's styles come after the opening screen", () => {
  const link = '<link rel="stylesheet" crossorigin href="/assets/index-a.css">';
  const built = stylesAfterOpening(page.replace("</head>", `  ${link}\n  </head>`));
  expect(built.split(link)).toHaveLength(2);
  expect(built.indexOf(link)).toBeGreaterThan(built.indexOf('id="opening"'));
  expect(built.indexOf(link)).toBeLessThan(built.indexOf("</body>"));
  expect(() => stylesAfterOpening(page)).toThrow("no style file");
});
