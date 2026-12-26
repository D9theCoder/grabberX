import type { Locator, Page } from "@playwright/test";
import { LOOKS, accountFor, chooseLook, clip, expect, test } from "./helpers";

// Two real, tiny clips: the viewer's own controls need a video the browser can play. One worker makes and removes them.
test.describe.configure({ mode: "serial" });
const account = "example_player_e2e";
accountFor(account, async () => {
  const video = await clip();
  return { "Video/1800000000000009001_1.webm": video, "Video/1800000000000009002_1.webm": video };
});

async function openFirst(page: Page) {
  await page.goto(`/library/${account}`);
  await page.locator("button[data-index]").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("video")).toBeVisible();
  await expect.poll(() => dialog.locator("video").evaluate((el: HTMLVideoElement) => el.duration)).toBeGreaterThan(5);
  // While the viewer opens, a click at its left still reaches the sidebar under it.
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.elementFromPoint(100, innerHeight / 2)))).toBe(true);
  const video = <T>(read: (el: HTMLVideoElement) => T) => dialog.locator("video").evaluate(read);
  const scale = () => video((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  return { dialog, video, scale };
}

test("zoom scales the picture only, and in fullscreen everything stays in reach, menus and questions too", async ({ page }) => {
  const { dialog, scale } = await openFirst(page);
  await expect(dialog.locator("video")).not.toHaveAttribute("controls", /.*/);
  const bar = dialog.getByRole("group", { name: "Video controls" });
  await expect(bar).toBeVisible();
  const barBefore = await bar.boundingBox();
  const zoomIn = async () => {
    await page.keyboard.press("+");
    await expect.poll(scale).toBeGreaterThan(1.4);
  };
  await zoomIn();
  expect(await bar.boundingBox()).toEqual(barBefore);

  // Fullscreen is the viewer's, never the video's, so the zoom keeps working inside it.
  await page.keyboard.press("0");
  const header = dialog.getByRole("toolbar", { name: "Viewer actions" });
  const filmstrip = dialog.getByRole("group", { name: "Nearby files" });
  await expect(header).toBeVisible();
  await expect(filmstrip).toBeVisible();
  await dialog.getByRole("button", { name: "Fullscreen", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.tagName ?? null)).toBe("HTML");
  // Only the picture and its control bar stay.
  await expect(header).toHaveCount(0);
  await expect(filmstrip).toHaveCount(0);
  await expect(bar).toBeVisible();
  await zoomIn();
  await dialog.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect(header).toBeVisible();
  await expect(filmstrip).toBeVisible();

  // The header's own button goes away with the header; the shortcuts must outlive it.
  await page.keyboard.press("0");
  await dialog.getByRole("button", { name: "Fullscreen (F)" }).click();
  await expect(header).toHaveCount(0);
  await zoomIn();
  await page.keyboard.press("f");
  await expect(header).toBeVisible();
  await page.keyboard.press("0");

  await page.keyboard.press("f");
  await expect(header).toHaveCount(0);
  const loop = dialog.getByRole("button", { name: "Loop" });
  await loop.click();
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  for (const name of ["Autoplay", "Mute", "Playback speed", "Motion settings"]) await expect(dialog.getByRole("button", { name })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Smooth motion/ })).toBeVisible();

  // Nothing outside the fullscreen element is drawn, which no visibility check would notice.
  const drawn = (item: Locator) =>
    item.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const top = document.elementFromPoint(x + width / 2, y + height / 2);
      return document.fullscreenElement !== null && document.fullscreenElement.contains(element) && top !== null && (element.contains(top) || top.contains(element));
    });
  await dialog.getByRole("button", { name: "Motion settings" }).click();
  await expect.poll(() => drawn(page.getByRole("menuitemcheckbox", { name: "Smooth motion" }))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await dialog.locator("video").click({ button: "right" });
  await expect.poll(() => drawn(page.getByRole("menuitem").first())).toBe(true);
  await page.keyboard.press("Escape");
  await dialog.focus();
  await page.keyboard.press("Delete");
  await expect.poll(() => drawn(page.getByRole("alertdialog"))).toBe(true);
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
});

test("a double click skips 5 seconds, and speed and autoplay are kept for the next file", async ({ page }) => {
  const { dialog, video, scale } = await openFirst(page);
  const time = () => video((el) => el.currentTime);
  await video((el) => {
    el.pause();
    el.currentTime = 6;
  });
  const stage = (await dialog.locator("[style*='touch-action']").first().boundingBox())!;
  const doubleClickAt = (x: number) => page.mouse.dblclick(stage.x + stage.width * x, stage.y + stage.height / 2);
  await doubleClickAt(0.9);
  await expect.poll(time).toBeCloseTo(11, 0);
  await doubleClickAt(0.1);
  await expect.poll(time).toBeCloseTo(6, 0);
  expect(await video((el) => el.paused)).toBe(true);
  await doubleClickAt(0.5);
  // Nothing should happen, so give a zoom the time to show before reading the scale.
  await page.waitForTimeout(500);
  expect(await scale()).toBe(1);

  const rate = () => video((el) => el.playbackRate);
  const speed = dialog.getByRole("button", { name: "Playback speed" });
  const slider = dialog.getByRole("slider", { name: "Playback speed" });
  const barHeight = async () => (await dialog.getByRole("group", { name: "Video controls" }).boundingBox())!.height;
  const closed = await barHeight();
  await speed.click();
  await slider.press("Home");
  const seen: number[] = [];
  for (let step = 0; step < 13; step++) {
    seen.push(await rate());
    await page.keyboard.press("ArrowRight");
  }
  expect(seen).toEqual([0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3]);
  // The slider sits on the button row, not on a row of its own, and a double click puts it back to 1x.
  expect(await barHeight()).toBe(closed);
  await slider.dblclick();
  expect(await rate()).toBe(1);
  await slider.press("ArrowRight");
  await dialog.focus();
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toContainText("2 of 2");
  await expect.poll(rate).toBe(1.25);

  const autoplay = dialog.getByRole("button", { name: "Autoplay" });
  const paused = () => video((el) => el.paused);
  await autoplay.click();
  await expect(autoplay).toHaveAttribute("aria-pressed", "true");
  await expect.poll(paused).toBe(false);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.locator("button[data-index]").first().click();
  await expect(autoplay).toHaveAttribute("aria-pressed", "true");
  await expect.poll(paused).toBe(false);
});

test("the player's sliders sit on the centre line of the buttons beside them, in every look", async ({ page }) => {
  const middle = async (item: Locator) => {
    const box = (await item.boundingBox())!;
    return box.y + box.height / 2;
  };
  for (const look of LOOKS) {
    await chooseLook(page, look);
    const { dialog } = await openFirst(page);
    const mute = dialog.getByRole("button", { name: "Mute" });
    await mute.hover();
    // The thumb's own element: a shadcn slider's input lies over it, the kit's is a point in the middle of its canvas.
    const parts = [dialog.getByRole("slider", { name: "Volume" }), ...(look === "shadcn" ? [dialog.locator("[data-slot=slider-track]").last()] : [])];
    for (const part of parts) {
      await expect.poll(async () => Math.abs((await middle(part)) - (await middle(mute.locator("svg")))), { message: look }).toBeLessThanOrEqual(0.5);
    }
  }
});
