import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { devices, expect, test } from "@playwright/test";
import { solidPng } from "./png";

/**
 * The phone screens, rendered and hydrated by the app itself. The network gateway in front of them (pairing,
 * permissions, `/m/api/*`) is covered by `src/server/mobile/*.test.ts`, which a browser test cannot reach here.
 */
const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
test.use(pixel);

// One worker for the file: each worker runs the hooks, and one finishing would delete the album under another.
test.describe.configure({ mode: "default" });

const account = "example_phone_e2e";

test.beforeAll(async () => {
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account, "Image");
  await mkdir(dir, { recursive: true });
  // The library lists a folder as an account only once it has an archive.
  await writeFile(join(dir, "..", "archive.sqlite3"), "");
  for (let index = 1; index <= 6; index++) {
    await writeFile(join(dir, `180000000000000000${index}_1.png`), solidPng(480, 640, [60, 40 * index, 120]));
  }
});

test.afterAll(async () => {
  await rm(join(process.env.GATHER_MEDIA_ROOT!, account), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

function crashesOf(page: Page): Error[] {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  return errors;
}

test("the phone Download form takes a site, an account and its options", async ({ page }) => {
  const errors = crashesOf(page);
  await page.goto("/m/download");
  await page.waitForLoadState("networkidle");

  await page.getByRole("combobox", { name: "Site" }).click();
  await page.getByRole("option", { name: "Bluesky" }).click();
  await page.getByRole("textbox", { name: "Account" }).fill("someone.bsky.social");
  await page.getByRole("button", { name: /^Options/ }).click();
  await expect(page.getByRole("radiogroup", { name: "Parallel downloads" })).toBeVisible();

  // iOS zooms the page into a field under 16px and does not zoom back.
  const small = await page.$$eval("input", (inputs) => inputs.filter((input) => Number.parseFloat(getComputedStyle(input).fontSize) < 16).length);
  expect(small).toBe(0);
  await expectNoCrashScreen(page);
  expect(errors).toEqual([]);
});

async function expectNoCrashScreen(page: Page) {
  await expect(page.getByText("This page hit a problem")).toHaveCount(0);
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(sideways).toBeLessThanOrEqual(0);
}

test("an album opens from the phone library and its viewer closes again", async ({ page }) => {
  const errors = crashesOf(page);
  await page.goto("/m");
  await page.getByRole("link", { name: new RegExp(account) }).click();
  await expect(page).toHaveURL(new RegExp(`/m/${account}`));

  await page.locator("[data-index='0']").click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toBeVisible();
  await page.goBack();
  await expect(viewer).toHaveCount(0);

  await expectNoCrashScreen(page);
  expect(errors).toEqual([]);
});

for (const [path, heading] of [
  ["/m/history", "History"],
  ["/m/settings", "Settings"],
  ["/m/download", /download/i],
] as const) {
  test(`the phone page ${path} renders`, async ({ page }) => {
    const errors = crashesOf(page);
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expectNoCrashScreen(page);
    expect(errors).toEqual([]);
  });
}
