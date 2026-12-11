// Draws the phone app's glass tab bar icons from the shared icon drawings, white on transparent: the bar tints them.
// Run it again only if an icon changes; the outputs are committed.
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const paths = readFileSync(new URL("../src/lib/icon-paths.ts", import.meta.url), "utf8");
const out = new URL("../mobile/assets/tabs/", import.meta.url);

const TABS = { library: "photos", favorites: "star", download: "downloadCircle", history: "clock", search: "search" };

mkdirSync(out, { recursive: true });
for (const [tab, icon] of Object.entries(TABS)) {
  const d = new RegExp(`\\b${icon}: "([^"]+)"`).exec(paths)?.[1];
  if (!d) throw new Error(`No icon named ${icon}`);
  for (const scale of [1, 2, 3]) {
    const size = 26 * scale;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
    await sharp(Buffer.from(svg))
      .png()
      .toFile(fileURLToPath(new URL(`${tab}${scale === 1 ? "" : `@${scale}x`}.png`, out)));
  }
}
console.log("tab icons written");
