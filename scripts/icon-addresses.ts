import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// App icons get an address made from their own picture (SAB-174): /icon-192.png is /icon-192.1a2b3c4d.png in the
// built app. Chrome never downloads an icon again while its address is the same, so without this a phone that
// installed the app keeps the old icon. Done by the build (vite.config.ts); the plain addresses keep answering.

export type Icon = { plain: string; name: string; picture: Buffer };

/** The pictures in public/ with their names in the built app (icon.svg is only the drawing they are made from). */
export function appIcons(publicDir: string): Icon[] {
  return readdirSync(publicDir)
    .filter((file) => /\.(png|svg)$/.test(file) && file !== "icon.svg")
    .sort()
    .map((plain) => {
      const picture = readFileSync(path.join(publicDir, plain));
      const { name, ext } = path.parse(plain);
      const hash = createHash("sha256").update(picture).digest("hex").slice(0, 8);
      return { plain, name: `${name}.${hash}${ext}`, picture };
    });
}

/** The text (page, manifest or service worker) with every icon's plain address changed to its built one. */
export function withIconAddresses(text: string, icons: Icon[]): string {
  return icons.reduce((done, { plain, name }) => done.replaceAll(`"/${plain}"`, `"/${name}"`), text);
}

/** What is wrong with the icons of a built app; empty when all is right. */
export function iconFaults(builtDir: string): string[] {
  const read = (file: string) => readFileSync(path.join(builtDir, file));
  const files = new Set(readdirSync(builtDir));
  const faults: string[] = [];
  const icons = appIcons(builtDir).filter(({ plain }) => !/\.[0-9a-f]{8}\.\w+$/.test(plain));
  for (const { plain, name, picture } of icons) {
    if (!files.has(name) || !read(name).equals(picture)) faults.push(`${name} is not the picture ${plain}`);
  }
  const right = new Set(icons.map(({ name }) => `/${name}`));
  for (const file of ["index.html", "manifest.webmanifest", "sw.js"]) {
    const used = [
      ...read(file)
        .toString()
        .matchAll(/"(\/[\w.-]+\.(?:png|svg))"/g),
    ].map((m) => m[1] as string);
    if (used.length === 0) faults.push(`${file} names no icon`);
    for (const address of used) if (!right.has(address)) faults.push(`${file} uses ${address}`);
  }
  return faults;
}
