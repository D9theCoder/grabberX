import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const src = join(dirname(fileURLToPath(import.meta.url)), "src");

/**
 * Liquid Glass is for what floats and for what lies over photos and video (docs/DESIGN.md §8.2). A control on a page or in a
 * sheet is painted (`useCapsuleFill`). A file belongs here only if all of the glass in it is one of the kinds named.
 */
const MAY_DRAW_GLASS = {
  "gallery/account-list.tsx": "the bar for the chosen accounts",
  "gallery/month-pill.tsx": "floats over the grid",
  "gallery/stage-button.tsx": "over a photo or video",
  "gallery/viewer.tsx": "over a photo or video",
  "settings/tabs.tsx": "tab bar",
  "ui/bars.tsx": "bars and notices that float",
  "ui/detached.tsx": "floats over the page",
  "ui/glass-options.tsx": "the sample of the Glass settings",
  "ui/glass-switch.tsx": "the knob while held",
  "ui/group.tsx": "the track of a segmented control in a toolbar",
  "ui/header.tsx": "toolbar",
  "ui/search-bar.tsx": "the search bar above the keyboard",
  "ui/overlays.tsx": "the edge round the solid ground of a sheet or dialog, as the PC's",
  "ui/slider.tsx": "the thumb while held",
  "ui/tab-bar.tsx": "tab bar",
};

test("only what floats, lies over media or is held draws glass", () => {
  const drawing = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && /<Glass\s/.test(readFileSync(join(src, file), "utf8")))
    .map((file) => relative(src, join(src, file)).replaceAll("\\", "/"));
  expect(drawing.sort()).toEqual(Object.keys(MAY_DRAW_GLASS).sort());
});
