import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const src = join(dirname(fileURLToPath(import.meta.url)), "src");

/**
 * Liquid Glass is for what floats, for what lies over photos and video, and for a screen's own tools at the head of its grid or list
 * (docs/DESIGN.md §8.2). Any other control on a page or in a sheet is painted (`useCapsuleFill`), and only moves as glass (`FlatMotion`). A file belongs here only if all of the glass in it is one of the kinds named.
 */
const MAY_DRAW_GLASS = {
  "gallery/account-list.tsx": "the bar for the chosen accounts",
  "gallery/month-pill.tsx": "floats over the grid",
  "gallery/stage-button.tsx": "over a photo or video",
  "gallery/video.tsx": "over a video",
  "gallery/viewer.tsx": "over a photo or video",
  "settings/tabs.tsx": "tab bar",
  "ui/bars.tsx": "bars and notices that float",
  "ui/detached.tsx": "floats over the page",
  "ui/glass-options.tsx": "the sample of the Glass settings",
  "ui/glass-switch.tsx": "the knob while held",
  "ui/group.tsx": "the track of a segmented control in a toolbar, and a list's own filters",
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

const read = (file) => readFileSync(join(src, file), "utf8");

test("glass that scrolls with a page shows the page's colour: it can't look through the page that holds it", () => {
  for (const file of ["gallery/grid-tools.tsx", "gallery/account-list.tsx"]) expect(read(file), file).toMatch(/<GlassOnPage ground=/);
});

test("the viewer's glass can see the file, and the details that come up under the toolbar", () => {
  const viewer = read("gallery/viewer.tsx");
  const seen = viewer.slice(viewer.indexOf("<Backdrop "), viewer.indexOf("</Backdrop>"));
  expect(seen).toContain("<PageContent");
  expect(seen).toContain("<ViewerVideo");
  expect(seen).toContain("<Sheet inline onStage");
  // Glass inside what it looks at can't see it.
  expect(seen).not.toMatch(/<(Glass|StageRound|VideoControls|StageNote)\b/);
});

test("the glass over a processed video can see it", () => {
  const player = read("settings/smoothed-player.tsx");
  const seen = player.slice(player.indexOf("<Backdrop "), player.indexOf("</Backdrop>"));
  expect(seen).toContain("{glass ? stageView : null}");
  const stage = player.slice(player.indexOf("const stageView = ("), player.indexOf("<Portal>"));
  expect(stage).toContain("<VideoSurface");
  expect(stage).not.toMatch(/<(Glass|StageRound|VideoControls|StageNote)\b/);
});

test("a pressed tab is marked before its screen is opened", () => {
  const layout = read("app/(tabs)/_layout.tsx");
  const go = layout.slice(layout.indexOf("const go = ("), layout.indexOf("const shown ="));
  expect(go).toMatch(/setGoing\(\{ to, from: front\.key \}\);\s*next\.current = requestAnimationFrame\(open\)/);
  expect(layout).toContain("go(route.name, () => navigateToTab(route.key))");
});

test("every painted button moves as glass does", () => {
  const controls = read("ui/controls.tsx");
  for (const [name, end] of [["PillBody", "export function useCapsuleFill"], ["FilledButton", "export function PrimaryButton"]]) {
    const from = controls.indexOf(`function ${name}(`);
    expect(controls.slice(from, controls.indexOf(end, from)), name).toContain("<FlatMotion");
  }
});
