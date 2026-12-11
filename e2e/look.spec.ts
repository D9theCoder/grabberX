import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { solidPng } from "./png";

/** The two desktop looks (docs/DESIGN.md §2.1). Real scrollbars, so a sideways overflow would show. */
test.use({
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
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

test("the server's first answer already has the glass controls", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  // The server's own HTML already has them, so nothing is swapped after the page appears.
  const html = await (await page.request.get("/library")).text();
  expect(html).toContain("data-glass-host");

  await chooseGlass(page);
  await page.goto("/library");
  await expect(page.getByRole("button", { name: "Update all" })).toHaveAttribute("data-glass-host", "");
});

test("icon buttons keep their names, and removing files still asks first", async ({ page }) => {
  await chooseGlass(page);
  await page.goto("/library");
  await expect(page.getByRole("button", { name: "Update all" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check for updates" })).toBeVisible();

  await page.goto(`/library/${account}`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator("[data-index='0']").click();
  const selection = page.getByRole("toolbar", { name: "Selection" });
  await selection.getByRole("button", { name: "Delete" }).click();
  const box = page.getByRole("alertdialog");
  await expect(box).toContainText("Delete");
  await box.getByRole("button", { name: "Cancel" }).click();
  await expect(box).toHaveCount(0);
  await expect(selection).toBeVisible();
});

test("switches and menus in Liquid Glass change the setting they name", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await chooseGlass(page);
  await page.goto("/settings");
  await page.waitForLoadState("networkidle");

  const theme = page.getByRole("radiogroup", { name: "Theme" });
  await theme.getByRole("radio", { name: "Dark" }).click();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await theme.getByRole("radio", { name: "System" }).click();

  await page.getByRole("tab", { name: "Downloads" }).click();
  await expect(page.getByRole("tab", { name: "Downloads" })).toHaveAttribute("aria-selected", "true");
  const first = page.getByRole("tabpanel").getByRole("switch").first();
  const before = await first.getAttribute("aria-checked");
  await first.click();
  await expect(first).not.toHaveAttribute("aria-checked", before!);
  await first.click();
  await expect(first).toHaveAttribute("aria-checked", before!);
  expect(errors).toEqual([]);
});

test("the glass settings are there in Liquid Glass only, and are kept", async ({ page, context, baseURL }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/settings");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("radiogroup", { name: "Style" })).toHaveCount(0);

  await context.addCookies([{ name: "gather-look", value: "glass", url: baseURL! }]);
  await chooseGlass(page);
  await page.goto("/settings");
  await page.waitForLoadState("networkidle");

  const style = page.getByRole("radiogroup", { name: "Style" });
  const reset = page.getByRole("button", { name: "Reset" });
  const highRefresh = page.getByRole("switch", { name: "Match display refresh rate" });
  await expect(style.getByRole("radio", { name: "Standard" })).toBeChecked();
  await expect(highRefresh).not.toBeChecked();
  await expect(reset).toBeDisabled();

  await style.getByRole("radio", { name: "Frosted" }).click();
  const blur = page.getByRole("slider", { name: "Blur", exact: true });
  await expect(blur).toHaveValue("12");
  await page.getByRole("radio", { name: "Pink" }).click();
  await highRefresh.click();
  await expect(highRefresh).toBeChecked();
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("--glass-tint"))).toBe("#ff375f");

  // The server draws the page with the saved values, so no control moves after it appears.
  const served = await (await page.request.get("/settings")).text();
  expect(served).toContain('aria-checked="true" aria-label="Pink"');
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(style.getByRole("radio", { name: "Frosted" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Pink" })).toBeChecked();
  await expect(highRefresh).toBeChecked();

  await reset.click();
  await expect(style.getByRole("radio", { name: "Standard" })).toBeChecked();
  await expect(blur).toHaveValue("0");
  await expect(highRefresh).not.toBeChecked();
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--glass-tint"))).toBe("");
  expect(errors).toEqual([]);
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
