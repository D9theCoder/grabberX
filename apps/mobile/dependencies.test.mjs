import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const app = createRequire(import.meta.url);
// Expo's Babel preset reads the version of the runtime it finds from its own folder, and writes the bundle's helper
// imports for that one.
const preset = createRequire(app.resolve("babel-preset-expo/package.json"));

describe("the phone app's packages", () => {
  // The lockfile also holds @babel/runtime 8, nested under a PC package. Expo's packages ask for 7, so a regenerated
  // lockfile must not hoist the 8 to where the phone finds it.
  it.each([
    ["the app", app],
    ["Expo's Babel preset", preset],
  ])("gives %s Babel's runtime at 7", (_name, from) => {
    expect(from(from.resolve("@babel/runtime/package.json")).version).toMatch(/^7\./);
  });
});
