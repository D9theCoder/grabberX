import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";

const require = createRequire(import.meta.url);
const router = dirname(require.resolve("expo-router/package.json"));
const config = require("./metro.config.js");
const resolve = (originModulePath, name) => config.resolver.resolveRequest({ originModulePath, resolveRequest: () => "the router's own" }, name, "android");

// An update of expo-router can move or rename these files. Then every tab is taken apart and put together again at each press, and nothing says so.
test.each([
  ["bottom-tabs/views/BottomTabView.js", "./ScreenFallback"],
  ["stack/views/Stack/CardStack.js", "../Screens"],
])("the screens of %s stay in Android's view tree", (file, name) => {
  const origin = join(router, "build/react-navigation", file);
  expect(readFileSync(origin, "utf8")).toContain(`require("${name}")`);
  const used = [...readFileSync(origin, "utf8").matchAll(/\.(Maybe\w+)/g)].map((match) => match[1]);
  const { filePath } = resolve(origin, name);
  expect(existsSync(filePath)).toBe(true);
  const ours = readFileSync(filePath, "utf8");
  for (const part of new Set(used)) expect(ours, part).toContain(`export function ${part}(`);
});

test("nothing else of the router is swapped", () => {
  expect(resolve(join(router, "build/react-navigation/drawer/views/DrawerView.js"), "./ScreenFallback")).toBe("the router's own");
  expect(resolve(join(router, "build/react-navigation/stack/views/Stack/CardStack.js"), "./Card")).toBe("the router's own");
});
