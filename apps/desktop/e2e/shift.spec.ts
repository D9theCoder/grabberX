import type { Locator } from "@playwright/test";
import { expect, makeAccount, removeAccount, solidPng, test, visit } from "./helpers";

/**
 * Nothing may move unless the user moved it (docs/DESIGN.md §4.2). Headless Chromium hides scrollbars, which hides the
 * most common cause, so these run with the real ones. They take width on Windows and Linux, the app's platforms here.
 */
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return { x: Math.round(box!.x), y: Math.round(box!.y), width: Math.round(box!.width) };
};

test("the Settings tabs stay put whether or not a tab is long enough to scroll", async ({ page }) => {
  // Short enough that General fits and Storage does not.
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.goto("/settings");
  const tab = page.getByRole("tab", { name: "General" });
  const before = await boxOf(tab);
  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Offline copies on phones" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);
  expect(await boxOf(tab)).toEqual(before);
});

test("a setting says Saved without moving what is below it", async ({ page }) => {
  await visit(page, "/settings?tab=downloads");
  const field = page.getByLabel("History retention (runs)");
  const below = page.getByRole("switch", { name: "Update on a schedule" });
  const initial = await field.inputValue();
  const before = await boxOf(below);
  const save = async (value: string) => {
    await field.fill(value);
    await field.blur();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  };
  await save("150");
  expect(await boxOf(below)).toEqual(before);
  // Back, for the specs that share this settings file.
  await save(initial);
});

test("the desktop app's Settings rows are in the first paint", async ({ browser, baseURL }) => {
  const userAgent = "Mozilla/5.0 Chrome/140.0 grabberX/0.2.2 Electron/45.3.0";
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, userAgent });
  const page = await context.newPage();
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: "Browse…" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Window" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open the logs folder" })).toBeVisible();
  await context.close();
});

test("opening the viewer leaves a page too short to scroll where it was", async ({ page }) => {
  const account = "e2e_shift";
  await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng() });
  try {
    await visit(page, `/library/${account}`);
    const update = page.getByRole("button", { name: "Update", exact: true });
    const before = await boxOf(update);
    await page.locator("[data-index='0']").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await boxOf(update)).toEqual(before);
  } finally {
    await removeAccount(account);
  }
});
