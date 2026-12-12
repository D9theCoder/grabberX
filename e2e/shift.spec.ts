import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { solidPng } from "./png";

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
  // Short enough that General fits and Offline does not.
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.goto("/settings");
  const tab = page.getByRole("tab", { name: "General" });
  const before = await boxOf(tab);

  await page.getByRole("tab", { name: "Offline" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Offline on phone" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);

  expect(await boxOf(tab)).toEqual(before);
});

test("a setting says Saved without moving what is below it", async ({ page }) => {
  await page.goto("/settings?tab=downloads");
  await page.waitForLoadState("networkidle");
  const field = page.getByLabel("History retention (runs)");
  const below = page.getByRole("switch", { name: "Update on a schedule" });
  const initial = await field.inputValue();
  const before = await boxOf(below);

  await field.fill("150");
  await field.blur();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  expect(await boxOf(below)).toEqual(before);

  // Back, for the specs that share this settings file.
  await field.fill(initial);
  await field.blur();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
});

test("the desktop app's Settings rows are in the first paint", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    userAgent: "Mozilla/5.0 Chrome/140.0 grabberX/0.2.2 Electron/45.3.0",
  });
  const page = await context.newPage();
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: "Browse…" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Window" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open the logs folder" })).toBeVisible();
  await context.close();
});

test("opening the viewer leaves a page too short to scroll where it was", async ({ page }) => {
  const account = "e2e_shift";
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account);
  await mkdir(join(dir, "Image"), { recursive: true });
  await writeFile(join(dir, "archive.sqlite3"), "");
  await writeFile(join(dir, "Image", "1800000000000000001_1.png"), solidPng(160, 120, [90, 90, 140]));

  try {
    await page.goto(`/library/${account}`);
    await page.waitForLoadState("networkidle");
    const update = page.getByRole("button", { name: "Update", exact: true });
    const before = await boxOf(update);

    await page.locator("[data-index='0']").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await boxOf(update)).toEqual(before);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
