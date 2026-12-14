import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

// Playwright's own Chromium can't play H.264; Edge ships with Windows and decodes it as the desktop app does.
test.use({ channel: "msedge" });
// One graphics card, and both tests share the account.
test.describe.configure({ mode: "serial" });

const account = "example_smooth_e2e";
const repo = join(__dirname, "..", "..", "..");
const ffmpeg = join(repo, "build", "ffmpeg", "ffmpeg.exe");
const ready = existsSync(ffmpeg) && existsSync(join(repo, "build", "svpflow", "bin", "grabberx-smooth.exe"));

test.skip(!ready, "Needs `npm run fetch:ffmpeg` and `npm run build:svpflow`.");

test.beforeAll(async () => {
  if (!ready) return;
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account, "Video");
  await mkdir(dir, { recursive: true });
  const made = spawnSync(ffmpeg, [
    "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=330",
    "-t", "40", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
    join(dir, "1800000000000000001_1.mp4"),
  ]);
  expect(made.status, String(made.stderr)).toBe(0);
});

test.afterAll(async () => {
  await rm(join(process.env.GATHER_MEDIA_ROOT!, account), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

/** Frames the video element put on screen in one second. */
function framesPerSecond(page: Page): Promise<number> {
  return page.locator("[role=dialog] video").evaluate(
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

const state = (page: Page) =>
  page.locator("[role=dialog] video").evaluate((video: HTMLVideoElement) => ({ src: video.src, time: video.currentTime, paused: video.paused, duration: video.duration }));

test("smooth motion plays twice the frames, survives a seek and turns off again", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`/library/${account}?file=${encodeURIComponent("Video/1800000000000000001_1.mp4")}`);
  const dialog = page.locator("[role=dialog]");
  await expect(dialog.locator("video")).toBeVisible({ timeout: 30_000 });
  // Next's dev badge covers the Play button, so playback starts from the element once the page has had a click.
  await dialog.getByRole("button", { name: "Mute" }).click();
  await dialog.locator("video").evaluate((video: HTMLVideoElement) => video.play());
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(1);

  const button = dialog.getByRole("button", { name: /^Smooth motion/ });
  const before = await button.boundingBox();
  await button.click();
  await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toMatch(/^blob:/);
  // Turning it on moves nothing (docs/DESIGN.md §4.2).
  expect(await button.boundingBox()).toEqual(before);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await state(page)).paused).toBe(false);
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(2);
  expect((await state(page)).duration).toBeCloseTo(40, 0);
  expect(await framesPerSecond(page)).toBeGreaterThan(45);

  // Far past what has been made yet, so a new stream has to start there.
  await dialog.locator("video").evaluate((video: HTMLVideoElement) => {
    video.currentTime = 33;
  });
  await expect.poll(async () => (await state(page)).time, { timeout: 30_000 }).toBeGreaterThan(34);
  await dialog.locator("video").evaluate((video: HTMLVideoElement) => {
    video.currentTime = 3;
  });
  await expect.poll(async () => (await state(page)).time, { timeout: 30_000 }).toBeGreaterThan(4);
  await expect.poll(async () => (await state(page)).time).toBeLessThan(20);

  await button.click();
  await expect.poll(async () => (await state(page)).src).toContain("/api/media");
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(3);
  await expect.poll(async () => (await state(page)).paused).toBe(false);
  await expect(dialog.getByText("Couldn't load this file.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the frame rate follows the screen the window is on", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const asked: (string | null)[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/smooth" && !url.searchParams.has("info")) asked.push(url.searchParams.get("screen"));
  });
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

  await page.goto("/settings?tab=motion");
  const panel = page.locator("#panel-motion");
  await panel.getByRole("combobox", { name: "Frame rate" }).click();
  await page.getByRole("option", { name: "VSync (screen rate)" }).click();
  await expect(panel.getByText("Matches the screen the window is on: 90 Hz.")).toBeVisible();

  await page.goto(`/library/${account}?file=${encodeURIComponent("Video/1800000000000000001_1.mp4")}`);
  const dialog = page.locator("[role=dialog]");
  await expect(dialog.locator("video")).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "Mute" }).click();
  await dialog.locator("video").evaluate((video: HTMLVideoElement) => video.play());
  // The button's choice is remembered from the first test, so it may already be on.
  const button = dialog.getByRole("button", { name: /^Smooth motion/ });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toMatch(/^blob:/);
  await expect.poll(async () => (await state(page)).time).toBeGreaterThan(2);
  expect(asked.at(-1)).toBe("90");

  const before = await state(page);
  await page.evaluate(() => (window as unknown as { moveToScreen: (rate: number) => void }).moveToScreen(120));
  await expect.poll(() => asked.at(-1), { timeout: 30_000 }).toBe("120");
  await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toMatch(/^blob:/);
  await expect.poll(async () => (await state(page)).time, { timeout: 30_000 }).toBeGreaterThan(before.time + 1);
  await expect.poll(async () => (await state(page)).paused).toBe(false);
  await expect(dialog.getByText("Couldn't load this file.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a smoothed video is kept, plays from the saved copy, downloads and deletes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const short = "Video/1800000000000000002_1.mp4";
  const made = spawnSync(ffmpeg, [
    "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30",
    "-t", "6", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast",
    join(process.env.GATHER_MEDIA_ROOT!, account, short),
  ]);
  expect(made.status, String(made.stderr)).toBe(0);

  await page.goto(`/library/${account}?file=${encodeURIComponent(short)}`);
  const dialog = page.locator("[role=dialog]");
  const video = dialog.locator("video");
  await expect(video).toBeVisible({ timeout: 30_000 });
  const button = dialog.getByRole("button", { name: /^Smooth motion/ });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  // Short enough to be read whole at once, so the stream itself becomes the saved copy.
  const saved = async () => {
    const answer = await (await page.request.get("/api/smooth/library")).json();
    return (answer.library.items as { path: string; state: string }[]).find((item) => item.path === short)?.state;
  };
  await expect.poll(saved, { timeout: 30_000 }).toBe("saved");

  await page.reload();
  await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toContain("/api/smooth/file");
  // The source is set before its length is known.
  await expect.poll(async () => Math.round((await state(page)).duration)).toBe(6);

  await dialog.getByRole("button", { name: "Download", exact: true }).click();
  const [fromPlayer] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Download smoothed video" }).click()]);
  expect(fromPlayer.suggestedFilename()).toMatch(/^1800000000000000002_1_open-svpflow-.+-fps\.mp4$/);

  await page.goto("/settings?tab=motion");
  const item = page.locator("#panel-motion [data-smooth-item]").filter({ hasText: "1800000000000000002_1" });
  await expect(item).toHaveAttribute("data-smooth-item", "saved");
  await item.getByRole("button", { name: /^Delete / }).click();
  await expect(item).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("slow motion asks for more frames, and the player's picker changes the algorithm", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const streams: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/smooth" && !url.searchParams.has("info")) streams.push(url);
  });

  await page.goto(`/library/${account}?file=${encodeURIComponent("Video/1800000000000000001_1.mp4")}`);
  const dialog = page.locator("[role=dialog]").first();
  const video = dialog.locator("video");
  await expect(video).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "Mute" }).click();
  await video.evaluate((element: HTMLVideoElement) => element.play());
  const button = dialog.getByRole("button", { name: /^Smooth motion/ });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toMatch(/^blob:|api\/smooth\/file/);

  // 1× to 0.5×: two steps down the speed slider. What is on screen stays until the new stream takes over.
  await dialog.getByRole("button", { name: "Playback speed" }).click();
  const speed = dialog.getByRole("slider", { name: "Playback speed" });
  await speed.press("ArrowLeft");
  await speed.press("ArrowLeft");
  await expect.poll(() => streams.at(-1)?.searchParams.get("speed"), { timeout: 30_000 }).toBe("0.5");
  await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toMatch(/^blob:/);
  await expect.poll(async () => video.evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(0.5);
  await expect.poll(async () => (await state(page)).paused).toBe(false);
  // Twice the frames of video, at half the speed: still about 60 a second on screen.
  await expect.poll(() => framesPerSecond(page), { timeout: 30_000 }).toBeGreaterThan(45);

  const before = streams.length;
  await dialog.getByRole("button", { name: "Interpolation algorithm" }).click();
  const picker = dialog.getByRole("menu", { name: "Interpolation algorithm" });
  await expect(picker.getByRole("menuitemradio", { name: /^Block search/ })).toBeChecked();
  // 23 is what the default preset already uses, so another one is picked.
  await picker.getByRole("menuitemradio", { name: /^13 · Fewest artifacts/ }).click();
  await expect(picker.getByRole("menuitemradio", { name: /^13 · Fewest artifacts/ })).toBeChecked();
  await expect.poll(() => streams.length, { timeout: 30_000 }).toBeGreaterThan(before);
  const stored = () => readFile(join(process.env.GATHER_HOME!, "interpolation.json"), "utf8").then(JSON.parse, () => null);
  expect((await stored()).values["smooth.algo"]).toBe(13);
  await expect.poll(async () => (await state(page)).paused).toBe(false);

  // Escape closes the list, not the viewer.
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(video).toBeVisible();

  // An AI engine that isn't there: the original plays, under a notice.
  await dialog.getByRole("button", { name: "Interpolation algorithm" }).click();
  await picker.getByRole("menuitemradio", { name: /^RIFE/ }).click();
  await expect(dialog.getByText("The AI engine isn't set up")).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await state(page)).src).toContain("/api/media");
  await picker.getByRole("menuitemradio", { name: /^Block search/ }).click();
  await expect.poll(async () => (await state(page)).src, { timeout: 30_000 }).toMatch(/^blob:/);
  await picker.getByRole("menuitemradio", { name: /^23 · Fewest halos/ }).click();
  await expect(dialog.getByText("Couldn't load this file.")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// The kit's stylesheet for menus arrives with the first glass menu opened and stays for the life of the page, so the
// order matters: a menu elsewhere first, then the player's list, without a reload in between.
test("the player's algorithm list can be read after a glass menu has been open elsewhere", async ({ page }) => {
  // The library lists an account that has a download record.
  await writeFile(join(process.env.GATHER_MEDIA_ROOT!, account, "archive.sqlite3"), "");
  await page.addInitScript(() => localStorage.setItem("gather-look", "glass"));
  await page.goto("/settings?tab=motion");
  await page.getByRole("button", { name: "Frame rate", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.getByRole("link", { name: "Library" }).first().click();
  await page.getByRole("link", { name: new RegExp(account) }).first().click();
  await page.locator("button[data-index]").first().click();

  const dialog = page.locator("[role=dialog]").first();
  await dialog.getByRole("button", { name: "Interpolation algorithm" }).click();
  const list = dialog.getByRole("menu", { name: "Interpolation algorithm" });
  const row = list.getByRole("menuitemradio", { name: /^Block search/ });
  // Playwright calls a see-through element visible, so what reaches the screen is added up here.
  await expect
    .poll(() => row.evaluate((element) => {
      let shown = 1;
      for (let node: Element | null = element; node; node = node.parentElement) shown *= Number(getComputedStyle(node).opacity);
      return shown;
    }))
    .toBe(1);
  expect(await list.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
});

test("an AI engine that isn't set up says so instead of playing", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/settings?tab=motion");
  const panel = page.locator("#panel-motion");
  await panel.getByRole("radio", { name: "RIFE" }).click();
  await expect(panel.getByRole("heading", { name: "AI engine" })).toBeVisible();
  await expect(panel.getByRole("combobox", { name: "Model" })).toBeVisible();
  const stored = () => readFile(join(process.env.GATHER_HOME!, "interpolation.json"), "utf8").then(JSON.parse, () => null);
  await expect.poll(async () => (await stored())?.engine).toBe("rife");

  await page.goto(`/library/${account}?file=${encodeURIComponent("Video/1800000000000000001_1.mp4")}`);
  const dialog = page.locator("[role=dialog]");
  await expect(dialog.locator("video")).toBeVisible({ timeout: 30_000 });
  const button = dialog.getByRole("button", { name: /^Smooth motion/ });
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  await expect(dialog.getByText("The AI engine isn't set up")).toBeVisible({ timeout: 30_000 });
  // The original goes on playing underneath.
  expect((await state(page)).src).toContain("/api/media");
  await dialog.getByRole("link", { name: "Set up" }).click();
  await expect(page).toHaveURL(/\/settings\?tab=motion/);

  await panel.getByRole("radio", { name: "open-svpflow" }).click();
  await expect.poll(async () => (await stored())?.engine).toBe("svpflow");
  expect(errors).toEqual([]);
});

test("the cache limits are kept", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/settings?tab=motion");
  const panel = page.locator("#panel-motion");
  const limit = panel.getByLabel("Space limit, GB");
  await expect(limit).toHaveValue("1");
  await expect(panel.getByLabel("Delete after, days")).toHaveValue("7");
  await limit.fill("2.5");
  await limit.blur();
  await panel.getByLabel("Delete after, days").fill("3");
  await panel.getByLabel("Delete after, days").blur();
  const stored = () => readFile(join(process.env.GATHER_HOME!, "smooth-cache.json"), "utf8").then(JSON.parse, () => null);
  await expect.poll(stored).toEqual({ keep: true, keepSpeeds: false, limitGB: 2.5, days: 3 });
  await page.reload();
  await expect(panel.getByLabel("Space limit, GB")).toHaveValue("2.5");
  await expect(panel.getByText("of 2.5 GB used")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the settings keep a choice", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/settings?tab=motion");
  const panel = page.locator("#panel-motion");
  await panel.getByRole("button", { name: "Show", exact: true }).click();
  await panel.getByRole("radio", { name: "Fast" }).click();
  await panel.getByRole("combobox", { name: "Method", exact: true }).click();
  await page.getByRole("option", { name: /^23 · Fewest halos/ }).click();
  const cover = panel.getByLabel("Cover mask strength");
  await cover.fill("80");
  await cover.blur();
  const stored = () => readFile(join(process.env.GATHER_HOME!, "interpolation.json"), "utf8").then(JSON.parse, () => null);
  await expect.poll(async () => (await stored())?.values?.["smooth.mask.cover"]).toBe(80);

  await page.reload();
  await expect(panel.getByRole("radio", { name: "Fast" })).toBeChecked();
  await expect(panel.getByRole("combobox", { name: "Method", exact: true })).toContainText("23");
  await panel.getByRole("button", { name: "Show", exact: true }).click();
  await expect(panel.getByLabel("Cover mask strength")).toHaveValue("80");
  expect(errors).toEqual([]);
});
