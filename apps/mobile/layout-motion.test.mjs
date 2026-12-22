import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// An animated size, place or filter goes through a layout that waits while React works; transform, opacity and colors
// don't. That made the glass slider's line lag behind its lens
// (docs/postmortems/2026-12-22-liquid-glass-frame-drops.md).
const LAYOUT = /(?<![.\w])(width|height|left|right|top|bottom|margin\w*|padding\w*|filter)\s*:/;

/** How many animated styles of a file still do it. Move with a transform instead of raising one of these. */
const KNOWN = {
  "gallery/video.tsx": 4,
  "ui/material.tsx": 1,
  "ui/overlays.tsx": 4,
  "ui/plain-slider.tsx": 2,
  "ui/search-bar.tsx": 2,
  "ui/tab-bar.tsx": 1,
};

function animatedStyles(source) {
  const found = [];
  for (const { index, 0: call } of source.matchAll(/useAnimatedStyle\(/g)) {
    const start = index + call.length;
    let end = start;
    for (let depth = 1; depth > 0 && end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")") depth--;
    }
    found.push(source.slice(start, end));
  }
  return found;
}

describe("animated styles", () => {
  it("move with transforms, not with a layout", () => {
    const src = join(import.meta.dirname, "src");
    const counts = {};
    for (const name of readdirSync(src, { recursive: true })) {
      if (!name.endsWith(".tsx")) continue;
      const count = animatedStyles(readFileSync(join(src, name), "utf8")).filter((style) => LAYOUT.test(style)).length;
      if (count > 0) counts[relative(src, join(src, name)).replaceAll("\\", "/")] = count;
    }
    expect(counts).toEqual(KNOWN);
  });
});
