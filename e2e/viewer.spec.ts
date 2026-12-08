import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { solidPng } from "./png";

// Headless Chromium hides scrollbars by default, and the bug this guards only exists when the page has one.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] }, reducedMotion: "no-preference" });

const account = "example_viewer_e2e";

test.beforeAll(async () => {
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account, "Image");
  await mkdir(dir, { recursive: true });
  const picture = solidPng(1600, 1200, [90, 120, 90]);
  for (let index = 0; index < 80; index++) {
    await writeFile(join(dir, `18000000000000000${String(index).padStart(2, "0")}_1.png`), picture);
  }
});

test.afterAll(async () => {
  await rm(join(process.env.GATHER_MEDIA_ROOT!, account), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

test("the picture lands where the viewer then shows it", async ({ page }) => {
  await page.goto(`/library/${account}`);
  const tile = page.locator("button[data-index='0']");
  await expect(tile.locator("img")).toBeVisible({ timeout: 30_000 });
  await tile.locator("img").evaluate((image: HTMLImageElement) => image.decode());
  expect(await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth)).toBeGreaterThan(0);

  // The flying copy is gone within a second, so it is recorded as it appears. Its own box is where the flight ends;
  // the transform only describes the way there.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const layer = document.querySelector<HTMLElement>("[data-testid=hero-layer]");
      if (!layer) return;
      document.body.dataset.landing = String(parseFloat(layer.style.left) + parseFloat(layer.style.width) / 2);
      observer.disconnect();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await tile.click();
  await expect(page.locator("body")).toHaveAttribute("data-landing", /\d/);
  await expect(page.getByTestId("hero-layer")).toHaveCount(0);
  const landing = Number(await page.locator("body").getAttribute("data-landing"));
  const shown = await page.locator("[role=dialog] img[data-viewer-media]").boundingBox();
  expect(Math.abs(shown!.x + shown!.width / 2 - landing)).toBeLessThan(1);
});
