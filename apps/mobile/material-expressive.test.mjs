import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "src");
const files = readdirSync(src, { recursive: true })
  .filter((name) => name.endsWith(".tsx"))
  .map((name) => ({ name: name.replaceAll("\\", "/"), text: readFileSync(join(src, name), "utf8") }));
const naming = (word) => files.filter(({ text }) => word.test(text)).map(({ name }) => name);

describe("Material 3 Expressive", () => {
  it("waits with its own shape on every screen, so Android's spinner is drawn in one place only", () => {
    expect(naming(/<ActivityIndicator\b/)).toEqual(["ui/loading.tsx"]);
  });
  it("shows how far something is with one bar, which is a wave there", () => {
    expect(naming(/WaveProgressView\b/)).toEqual(["ui/progress-rail.tsx"]);
    // A bar of a page's own would stay straight.
    expect(naming(/accessibilityRole="progressbar"/).filter((name) => !name.startsWith("ui/"))).toEqual([]);
  });
  it("finds the native drawings by the names JavaScript asks for", () => {
    const system = join(import.meta.dirname, "modules/system");
    const asked = [...readFileSync(join(system, "index.ts"), "utf8").matchAll(/requireNativeView<[^(]*>\("GrabberxSystem", "(\w+)"\)/g)].map(([, name]) => name);
    const module = readFileSync(join(system, "android/src/main/java/expo/modules/grabberxsystem/GrabberxSystemModule.kt"), "utf8");
    expect(asked.length).toBe(2);
    for (const name of asked) expect(module).toContain(`View(${name}::class)`);
  });
});
