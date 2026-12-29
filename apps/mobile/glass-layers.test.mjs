import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const folder = fileURLToPath(new URL("./modules/liquid-glass/android/src/main/java/expo/modules/grabberxglass/", import.meta.url));
const source = (name) => readFileSync(folder + name, "utf8");

// Android empties every RenderNode when the app leaves the screen (docs/postmortems/2026-12-22-glass-gone-on-return.md).
// Only a phone can show the result, so this holds the code to asking.
describe("glass that keeps a layer for later frames", () => {
  // It records its layers again in every draw, so it keeps none.
  const RECORDS_ALWAYS = ["GlassEdgeView.kt"];
  const keepers = readdirSync(folder).filter((name) => /[^\w]RenderNode\("/.test(source(name)) && !RECORDS_ALWAYS.includes(name));

  it("is where it was", () => expect(keepers.sort()).toEqual(["GlassBackdropView.kt", "LensLayers.kt", "PageBands.kt"]));

  it.each(keepers)("asks in %s whether Android still has it", (name) => expect(source(name)).toContain("hasDisplayList()"));

  it("asks for every layer a lens is made of", () => {
    const text = source("LensLayers.kt");
    const nodes = [...text.matchAll(/val (\w+) = RenderNode\("/g)].map(([, name]) => name);
    const held = /private fun held\(\) = (.*)/.exec(text)[1];
    expect(nodes.length).toBeGreaterThan(1);
    expect(nodes.filter((name) => !held.includes(`${name}.hasDisplayList()`))).toEqual([]);
  });

  it("records a lens again when it is gone, though nothing else changed", () => {
    expect(/val current = ([\s\S]*?)\n\s*\n/.exec(source("LensLayers.kt").replaceAll("\r", ""))?.[1]).toContain("&& held()");
  });
});
