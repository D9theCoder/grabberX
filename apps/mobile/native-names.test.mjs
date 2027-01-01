import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A release build is the first to run `scripts/check-apk.mjs`, so a list there that isn't the app's own stops a release.

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const KOTLIN = "modules/smooth-motion/android/src/main/java/expo/modules/grabberxsmooth";
const ENGINES = { LsfgNative: "../../scripts/lsfg/src/android.rs", RifeNative: "../../scripts/neural/src/android.rs", SmoothNative: "../../scripts/svpflow/smooth/src/android.rs" };

describe.each(Object.entries(ENGINES))("what %s calls in its native library", (name, rust) => {
  const called = [...read(`${KOTLIN}/${name}.kt`).matchAll(/external fun (\w+)/g)].map((match) => match[1]).sort();

  it("is what check-apk.mjs looks for", () => {
    const list = new RegExp(`grabberxsmooth/${name};": \\[([^\\]]+)\\]`).exec(read("../../scripts/check-apk.mjs"));
    expect(called.length).toBeGreaterThan(0);
    expect([...list[1].matchAll(/"(\w+)"/g)].map((match) => match[1]).sort()).toEqual(called);
  });

  it("is in the library", () => {
    const made = [...read(rust).matchAll(new RegExp(`Java_expo_modules_grabberxsmooth_${name}_(\\w+)`, "g"))].map((match) => match[1]);
    expect(called.filter((method) => !made.includes(method))).toEqual([]);
  });
});
