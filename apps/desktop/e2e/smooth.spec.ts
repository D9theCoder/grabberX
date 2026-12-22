import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { chooseGlass, expect, makeAccount, mediaPath, removeAccount, stored, test } from "./helpers";

// Playwright's own Chromium can't play H.264; Edge ships with Windows and decodes it as the desktop app does.
test.use({ channel: "msedge" });
// One graphics card, and both tests share the account.
test.describe.configure({ mode: "serial" });

const account = "example_smooth_e2e";
const long = "Video/1800000000000000001_1.mp4";
const repo = join(__dirname, "..", "..", "..");
const ffmpeg = join(repo, "build", "ffmpeg", "ffmpeg.exe");
const ready = existsSync(ffmpeg) && existsSync(join(repo, "build", "svpflow", "bin", "grabberx-smooth.exe"));

test.skip(!ready, "Needs `npm run fetch:ffmpeg` and `npm run build:svpflow`.");

/** A 30 fps H.264 test pattern in the account, with a tone when `sound` is set. */
function makeVideo(path: string, seconds: number, sound = false) {
  const picture = ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30"];
  const audio = sound ? ["-f", "lavfi", "-i", "sine=frequency=330"] : [];
  const codec = ["-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", ...(sound ? ["-c:a", "aac"] : [])];
  const args = ["-loglevel", "error", "-y", ...picture, ...audio, "-t", String(seconds), ...codec, mediaPath(account, path)];
  const made = spawnSync(ffmpeg, args);
  expect(made.status, String(made.stderr)).toBe(0);
}

test.beforeAll(async () => {
  if (!ready) return;
  await makeAccount(account, { "Video/.keep": "" });
  makeVideo(long, 40, true);
});

test.afterAll(() => removeAccount(account));

const dialogOf = (page: Page) => page.locator("[role=dialog]").first();
const state = (page: Page) =>
  dialogOf(page)
    .locator("video")
    .evaluate((video: HTMLVideoElement) => ({ src: video.src, time: video.currentTime, paused: video.paused, duration: video.duration }));
const src = (page: Page) => expect.poll(async () => (await state(page)).src, { timeout: 30_000 });
const time = (page: Page) => expect.poll(async () => (await state(page)).time, { timeout: 30_000 });
const playing = (page: Page) => expect.poll(async () => (await state(page)).paused).toBe(false);
const smoothButton = (page: Page) => dialogOf(page).getByRole("button", { name: /^Smooth motion/ });

/** The button's choice is remembered from an earlier test, so it may already be on. */
async function turnOn(page: Page) {
  if ((await smoothButton(page).getAttribute("aria-pressed")) !== "true") await smoothButton(page).click();
}

async function open(page: Page, file = long) {
  await page.goto(`/library/${account}?file=${encodeURIComponent(file)}`);
  await expect(dialogOf(page).locator("video")).toBeVisible({ timeout: 30_000 });
}

async function play(page: Page) {
  // Next's dev badge covers the start of the bar, so Mute is pressed by key. Playback starts from the element.
  await dialogOf(page).getByRole("button", { name: "Mute" }).press("Enter");
  await dialogOf(page).locator("video").evaluate((video: HTMLVideoElement) => video.play());
}

const seek = (page: Page, seconds: number) =>
  dialogOf(page)
    .locator("video")
    .evaluate((video: HTMLVideoElement, to) => {
      video.currentTime = to;
    }, seconds);

/** Frames the video element put on screen in one second. */
function framesPerSecond(page: Page): Promise<number> {
  return dialogOf(page)
    .locator("video")
    .evaluate(
      (video: HTMLVideoElement) =>
        new Promise<number>((resolve) => {
          let first: number | null = null;
          let last = 0;
          const tick = (now: number, frame: VideoFrameCallbackMetadata) => {
            if (first === null) first = frame.presentedFrames;
            last = frame.presentedFrames;
            if (performance.now() - start < 1000) video.requestVideoFrameCallback(tick);
            else resolve(last - first);
          };
          const start = performance.now();
          video.requestVideoFrameCallback(tick);
        }),
    );
}

/** The streams the player asks for from now on. */
function watchStreams(page: Page): URL[] {
  const streams: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/smooth" && !url.searchParams.has("info")) streams.push(url);
  });
  return streams;
}

const motionPanel = async (page: Page) => {
  await page.goto("/settings?tab=motion");
  return page.locator("#panel-motion");
};

test("smooth motion plays twice the frames, survives a seek and turns off again", async ({ page }) => {
  await open(page);
  await play(page);
  await time(page).toBeGreaterThan(1);
  const button = smoothButton(page);
  const before = await button.boundingBox();
  await button.click();
  await src(page).toMatch(/^blob:/);
  // Turning it on moves nothing (docs/DESIGN.md §4.2).
  expect(await button.boundingBox()).toEqual(before);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await playing(page);
  await time(page).toBeGreaterThan(2);
  expect((await state(page)).duration).toBeCloseTo(40, 0);
  expect(await framesPerSecond(page)).toBeGreaterThan(45);

  // Far past what has been made yet, so a new stream has to start there.
  await seek(page, 33);
  await time(page).toBeGreaterThan(34);
  await seek(page, 3);
  await time(page).toBeGreaterThan(4);
  await time(page).toBeLessThan(20);

  await button.click();
  await src(page).toContain("/api/media");
  await time(page).toBeGreaterThan(3);
  await playing(page);
  await expect(dialogOf(page).getByText("Couldn't load this file.")).toHaveCount(0);
});

test("the frame rate follows the screen the window is on", async ({ page }) => {
  const asked = watchStreams(page);
  const screen = () => asked.at(-1)?.searchParams.get("screen");
  // Stands in for the desktop shell, on a window that can be moved to another screen.
  await page.addInitScript(() => {
    let rate = 90;
    const listeners = new Set<(rate: number) => void>();
    Object.assign(window, {
      gatherShell: {
        getScreenRate: async () => rate,
        onScreenRate: (listener: (rate: number) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      moveToScreen: (next: number) => {
        rate = next;
        listeners.forEach((listener) => listener(next));
      },
    });
  });

  const panel = await motionPanel(page);
  await panel.getByRole("combobox", { name: "Frame rate" }).click();
  await page.getByRole("option", { name: "VSync (screen rate)" }).click();
  await expect(panel.getByText("Matches the screen the window is on: 90 Hz.")).toBeVisible();

  await open(page);
  await play(page);
  await turnOn(page);
  await src(page).toMatch(/^blob:/);
  await time(page).toBeGreaterThan(2);
  expect(screen()).toBe("90");

  const before = await state(page);
  await page.evaluate(() => (window as unknown as { moveToScreen: (rate: number) => void }).moveToScreen(120));
  await expect.poll(screen, { timeout: 30_000 }).toBe("120");
  await src(page).toMatch(/^blob:/);
  await time(page).toBeGreaterThan(before.time + 1);
  await playing(page);
  await expect(dialogOf(page).getByText("Couldn't load this file.")).toHaveCount(0);
});

test("a smoothed video is kept, plays from the saved copy, downloads and deletes", async ({ page }) => {
  const short = "Video/1800000000000000002_1.mp4";
  makeVideo(short, 6);
  await open(page, short);
  await turnOn(page);
  // Short enough to be read whole at once, so the stream itself becomes the saved copy.
  const saved = async () => {
    const answer = await (await page.request.get("/api/smooth/library")).json();
    return (answer.library.items as { path: string; state: string }[]).find((item) => item.path === short)?.state;
  };
  await expect.poll(saved, { timeout: 30_000 }).toBe("saved");

  await page.reload();
  await src(page).toContain("/api/smooth/file");
  // The source is set before its length is known.
  await expect.poll(async () => Math.round((await state(page)).duration)).toBe(6);

  await dialogOf(page).getByRole("button", { name: "Download", exact: true }).click();
  const menuItem = page.getByRole("menuitem", { name: "Download smoothed video" });
  const [fromPlayer] = await Promise.all([page.waitForEvent("download"), menuItem.click()]);
  expect(fromPlayer.suggestedFilename()).toMatch(/^1800000000000000002_1_open-svpflow-.+-fps\.mp4$/);

  const panel = await motionPanel(page);
  const item = panel.locator("[data-smooth-item]").filter({ hasText: "1800000000000000002_1" });
  await expect(item).toHaveAttribute("data-smooth-item", "saved");
  await item.getByRole("button", { name: /^Delete / }).click();
  await expect(item).toHaveCount(0);
});

test("slow motion asks for more frames, and the player's motion menu changes how it is made", async ({ page }) => {
  const streams = watchStreams(page);
  const dialog = dialogOf(page);
  await open(page);
  await play(page);
  await turnOn(page);
  await src(page).toMatch(/^blob:|api\/smooth\/file/);

  // 1× to 0.5×: two steps down the speed slider. What is on screen stays until the new stream takes over.
  await dialog.getByRole("button", { name: "Playback speed" }).click();
  const speed = dialog.getByRole("slider", { name: "Playback speed" });
  await speed.press("ArrowLeft");
  await speed.press("ArrowLeft");
  await expect.poll(() => streams.at(-1)?.searchParams.get("speed"), { timeout: 30_000 }).toBe("0.5");
  await src(page).toMatch(/^blob:/);
  await expect.poll(() => dialog.locator("video").evaluate((el: HTMLVideoElement) => el.playbackRate)).toBe(0.5);
  await playing(page);
  // Twice the frames of video, at half the speed: still about 60 a second on screen.
  await expect.poll(() => framesPerSecond(page), { timeout: 30_000 }).toBeGreaterThan(45);

  const before = streams.length;
  const settings = dialog.getByRole("button", { name: "Motion settings" });
  await settings.click();
  const picker = dialog.getByRole("menu", { name: "Motion settings" });
  const row = (name: RegExp) => picker.getByRole("menuitem", { name });
  const choice = (name: RegExp) => picker.getByRole("menuitemradio", { name });
  await expect(picker.getByRole("menuitemcheckbox", { name: "Smooth motion" })).toBeChecked();
  await expect(row(/^Algorithm/)).toContainText("Block search");
  await row(/^Method/).click();
  // 23 is what the default preset already uses, so another one is picked.
  await choice(/^13 · Fewest artifacts/).click();
  await expect(choice(/^13 · Fewest artifacts/)).toBeChecked();
  await expect.poll(() => streams.length, { timeout: 30_000 }).toBeGreaterThan(before);
  expect((await stored("interpolation.json")).values["smooth.algo"]).toBe(13);
  await playing(page);

  // By keyboard, Back goes to the row that opened the page, and the keys stay the menu's. The pointer is out of the way:
  // the highlight follows it, also when the menu changes size under it.
  await page.mouse.move(5, 5);
  await row(/^Back/).press("Enter");
  await expect(row(/^Method/)).toContainText("13 · Fewest artifacts");
  await expect(row(/^Method/)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row(/^Frame rate/)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker.getByRole("menuitemradio", { checked: true })).toBeFocused();
  const streamsBefore = streams.length;
  await choice(/^90 fps/).click();
  await expect(choice(/^90 fps/)).toBeChecked();
  await expect.poll(() => streams.length, { timeout: 30_000 }).toBeGreaterThan(streamsBefore);
  expect((await stored("interpolation.json")).target).toBe("90");
  await choice(/^60 fps/).click();
  await expect(choice(/^60 fps/)).toBeChecked();

  // Escape closes the menu, not the viewer.
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(dialog.locator("video")).toBeVisible();

  // An AI engine that isn't there: the original plays, under a notice.
  await settings.click();
  await row(/^Algorithm/).click();
  await choice(/^RIFE/).click();
  await expect(dialog.getByText("The AI engine isn't set up")).toBeVisible({ timeout: 30_000 });
  await src(page).toContain("/api/media");
  await choice(/^Block search/).click();
  await src(page).toMatch(/^blob:/);
  await row(/^Back/).click();
  await row(/^Method/).click();
  await choice(/^23 · Fewest halos/).click();
  await expect(dialog.getByText("Couldn't load this file.")).toHaveCount(0);
});

// The kit's stylesheet for menus arrives with the first glass menu opened and stays for the life of the page, so the
// order matters: a menu elsewhere first, then the player's list, without a reload in between.
test("the player's motion menu can be read after a glass menu has been open elsewhere", async ({ page }) => {
  // The library lists an account that has a download record.
  await writeFile(mediaPath(account, "archive.sqlite3"), "");
  await chooseGlass(page);
  await page.goto("/settings?tab=motion");
  await page.getByRole("button", { name: "Frame rate", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.getByRole("link", { name: "Library" }).first().click();
  await page.getByRole("link", { name: new RegExp(account) }).first().click();
  await page.locator("button[data-index]").first().click();

  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "Motion settings" }).click();
  const list = dialog.getByRole("menu", { name: "Motion settings" });
  // Playwright calls a see-through element visible, so what reaches the screen is added up here.
  const opacity = () =>
    list.getByRole("menuitem", { name: /^Algorithm/ }).evaluate((element) => {
      let shown = 1;
      for (let node: Element | null = element; node; node = node.parentElement) shown *= Number(getComputedStyle(node).opacity);
      return shown;
    });
  await expect.poll(opacity).toBe(1);
  expect(await list.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
});

test("an AI engine that isn't set up says so instead of playing", async ({ page }) => {
  const panel = await motionPanel(page);
  await panel.getByRole("radio", { name: "RIFE" }).click();
  await expect(panel.getByRole("heading", { name: "AI engine" })).toBeVisible();
  await expect(panel.getByRole("combobox", { name: "Model" })).toBeVisible();
  const engine = async () => (await stored("interpolation.json"))?.engine;
  await expect.poll(engine).toBe("rife");

  await open(page);
  await turnOn(page);
  await expect(dialogOf(page).getByText("The AI engine isn't set up")).toBeVisible({ timeout: 30_000 });
  // The original goes on playing underneath.
  expect((await state(page)).src).toContain("/api/media");
  await dialogOf(page).getByRole("link", { name: "Set up" }).click();
  await expect(page).toHaveURL(/\/settings\?tab=motion/);
  await panel.getByRole("radio", { name: "open-svpflow" }).click();
  await expect.poll(engine).toBe("svpflow");
});

test("the cache limits are kept", async ({ page }) => {
  const panel = await motionPanel(page);
  const days = panel.getByLabel("Delete after, days");
  await expect(days).toHaveValue("7");
  await panel.getByRole("link", { name: "Limit and Clear" }).click();
  await page.getByRole("button", { name: "Limit for processed videos: 1 GB" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Or type a size (GB)").fill("2.5");
  await dialog.getByRole("button", { name: "Set to 2.5 GB" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("tab", { name: "Motion" }).click();
  await days.fill("3");
  await days.blur();
  await expect.poll(() => stored("smooth-cache.json")).toEqual({ keep: true, keepSpeeds: false, limitGB: 2.5, days: 3 });
  await page.reload();
  await expect(panel.getByText("of 2.5 GB used")).toBeVisible();
});

test("the settings keep a choice", async ({ page }) => {
  const panel = await motionPanel(page);
  const show = panel.getByRole("button", { name: "Show", exact: true });
  const method = panel.getByRole("combobox", { name: "Method", exact: true });
  const cover = panel.getByLabel("Cover mask strength");
  await show.click();
  await panel.getByRole("radio", { name: "Fast" }).click();
  await method.click();
  await page.getByRole("option", { name: /^23 · Fewest halos/ }).click();
  await cover.fill("80");
  await cover.blur();
  await expect.poll(async () => (await stored("interpolation.json"))?.values?.["smooth.mask.cover"]).toBe(80);

  await page.reload();
  await expect(panel.getByRole("radio", { name: "Fast" })).toBeChecked();
  await expect(method).toContainText("23");
  await show.click();
  await expect(cover).toHaveValue("80");
});
