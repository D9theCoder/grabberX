import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { solidPng } from "./png";

/**
 * The two desktop looks (docs/DESIGN.md §2.1). Real scrollbars, so a sideways overflow would show. Transparency is
 * forced on: Chromium takes it from Windows, and with it off the glass is solid by design.
 */
test.use({
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--blink-settings=prefersReducedTransparency=false"] },
});

// One worker, so one test's cleanup can't remove the album another is using.
test.describe.configure({ mode: "default" });

const account = "e2e_look";
const dir = () => join(process.env.GATHER_MEDIA_ROOT!, account);

test.beforeAll(async () => {
  await mkdir(join(dir(), "Image"), { recursive: true });
  await writeFile(join(dir(), "archive.sqlite3"), "");
  for (let index = 0; index < 3; index++) {
    await writeFile(join(dir(), "Image", `180000000000000010${index}_1.png`), solidPng(160, 120, [90, 90 + index * 40, 140]));
  }
});

test.afterAll(async () => {
  await rm(dir(), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

const html = (page: Page) => page.locator("html");
const chooseGlass = (page: Page) => page.addInitScript(() => localStorage.setItem("gather-look", "glass"));

test("Classic is the default, Liquid Glass applies at once and is remembered", async ({ page }) => {
  await page.goto("/settings");
  const look = page.getByRole("radiogroup", { name: "Look" });
  await expect(look.getByRole("radio", { name: "Classic" })).toBeChecked();
  await expect(html(page)).not.toHaveAttribute("data-look");

  await look.getByRole("radio", { name: "Liquid Glass" }).click();
  await expect(html(page)).toHaveAttribute("data-look", "glass");
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCSS("position", "fixed");

  await page.reload();
  await expect(html(page)).toHaveAttribute("data-look", "glass");
  await expect(look.getByRole("radio", { name: "Liquid Glass" })).toBeChecked();

  await look.getByRole("radio", { name: "Classic" }).click();
  await expect(html(page)).not.toHaveAttribute("data-look");
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCSS("position", "sticky");
});

test("the saved look is on the page before anything is drawn", async ({ page }) => {
  await chooseGlass(page);
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      (window as { lookAtBody?: string }).lookAtBody = document.documentElement.dataset.look ?? "classic";
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/library");
  expect(await page.evaluate(() => (window as { lookAtBody?: string }).lookAtBody)).toBe("glass");
});

test("the phone pages keep their one look", async ({ page }) => {
  await chooseGlass(page);
  await page.goto("/m");
  await page.waitForLoadState("networkidle");
  await expect(html(page)).not.toHaveAttribute("data-look");
});

test("every desktop page works in Liquid Glass without scrolling sideways", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await chooseGlass(page);

  for (const path of ["/", "/library", `/library/${account}`, "/library?view=favorites", "/history", "/settings"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(page.getByText("This page couldn't load")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});

test("toolbar icons keep their names, and a confirmation appears beside the button that asked", async ({ page }) => {
  await chooseGlass(page);
  await page.goto("/library");
  await expect(page.getByRole("button", { name: "Update all" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check for updates" })).toBeVisible();

  await page.goto(`/library/${account}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator("[data-index='0']").click();
  const selection = page.getByRole("toolbar", { name: "Selection" });
  // The refraction filter is in place on the floating bar.
  await expect.poll(() => selection.evaluate((bar) => getComputedStyle(bar).backdropFilter)).toContain("url(");

  const ask = selection.getByRole("button", { name: "Delete" });
  const from = (await ask.boundingBox())!;
  await ask.click();
  const box = page.getByRole("alertdialog");
  await expect(box).toBeVisible();
  const to = (await box.boundingBox())!;
  // Just below the button, or just above it when there is no room below.
  expect(Math.min(Math.abs(to.y - (from.y + from.height)), Math.abs(to.y + to.height - from.y))).toBeLessThan(24);
  expect(to.x).toBeLessThan(from.x + from.width);
  expect(to.x + to.width).toBeGreaterThan(from.x);
  await box.getByRole("button", { name: "Cancel" }).click();
  await expect(box).toHaveCount(0);
});

test("the viewer covers the floating sidebar", async ({ page }) => {
  await chooseGlass(page);
  await page.goto(`/library/${account}`);
  await page.waitForLoadState("networkidle");
  await page.locator("[data-index='0']").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.elementFromPoint(60, 400)?.closest("[role=dialog]") !== null)).toBe(true);
  await page.getByRole("button", { name: "Close (Esc)" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
