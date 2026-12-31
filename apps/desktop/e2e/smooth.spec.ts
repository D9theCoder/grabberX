import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { chooseLook, expect, makeAccount, mediaPath, OTHER_LOOKS, removeAccount, stored, test } from "./helpers";

// Playwright's own Chromium can't play H.264; Edge ships with Windows and decodes it as the desktop app does.
test.use({ channel: "msedge" });
// One graphics card, one account and one settings file.
test.describe.configure({ mode: "serial" });

const account = "example_smooth_e2e";
const long = "Video/1800000000000000001_1.mp4";
const repo = join(__dirname, "..", "..", "..");
const ffmpeg = join(repo, "build", "ffmpeg", "ffmpeg.exe");
const lsfgBuilt = existsSync(join(repo, "build", "lsfg", "bin", "grabberx-lsfg.exe"));
const rifeBuilt = existsSync(join(repo, "build", "neural", "bin", "grabberx-neural.exe"));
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

test("smooth motion plays more frames, follows the screen's rate, survives a seek and turns off again", async ({ page }) => {
  test.slow();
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
  const frameRate = async (option: string) => {
    await panel.getByRole("combobox", { name: "Frame rate" }).click();
    await page.getByRole("option", { name: option }).click();
  };
  await frameRate("VSync (screen rate)");
  await expect(panel.getByText("Matches the screen the window is on: 90 Hz.")).toBeVisible();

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
  expect(screen()).toBe("90");

  const there = (await state(page)).time;
  await page.evaluate(() => (window as unknown as { moveToScreen: (rate: number) => void }).moveToScreen(120));
  await expect.poll(screen, { timeout: 30_000 }).toBe("120");
  await src(page).toMatch(/^blob:/);
  await time(page).toBeGreaterThan(there + 1);
  await playing(page);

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
  await motionPanel(page);
  await frameRate("60 fps");
});

test("a smoothed video is kept, plays from the saved copy, downloads and deletes", async ({ page }) => {
  const short = "Video/1800000000000000002_1.mp4";
  makeVideo(short, 6);
  await open(page, short);
  await turnOn(page);
  // It never played, so it had no frame to hold: a black one would cover the thumbnail until Play.
  await src(page).toMatch(/^blob:/);
  expect(await dialogOf(page).locator("video").evaluate((video: HTMLVideoElement) => video.poster)).not.toMatch(/^data:/);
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

  await settings.click();
  await row(/^Method/).click();
  await choice(/^23 · Fewest halos/).click();
  await expect(dialog.getByText("Couldn't load this file.")).toHaveCount(0);
});

const settingsFile = () => join(process.env.GATHER_HOME!, "interpolation.json");
const version = (panel: Locator, name: "3.1" | "4") => panel.getByRole("radiogroup", { name: "LSFG version" }).getByRole("radio", { name, exact: true });

test("LSFG has a version to choose: 3.1 until 4 is chosen, with only the settings that version has", async ({ page }) => {
  // As it was saved before LSFG 4: no version in it.
  await writeFile(settingsFile(), JSON.stringify({ engine: "lsfg", lsfgPerformance: true, lsfgFlowScale: 0.5, target: "60" }));
  const panel = await motionPanel(page);
  const performance = panel.getByRole("switch", { name: "Performance mode" });
  await expect(version(panel, "3.1")).toBeChecked();
  await expect(performance).toBeChecked();

  const before = await version(panel, "4").boundingBox();
  await version(panel, "4").click();
  await expect(version(panel, "4")).toBeChecked();
  await expect(performance).toHaveCount(0);
  await expect(panel.getByRole("combobox", { name: "Motion detail" })).toContainText("50%");
  // What was pressed stays under the pointer.
  expect(await version(panel, "4").boundingBox()).toEqual(before);
  await expect.poll(async () => (await stored("interpolation.json")).lsfgVersion).toBe("4");
  await page.reload();
  await expect(version(panel, "4")).toBeChecked();

  // A Lossless.dll that hasn't got the version says so beside the choice.
  if (lsfgBuilt) {
    const dll = join(process.env.GATHER_HOME!, "Lossless.dll");
    await writeFile(dll, "no shaders in here");
    const path = panel.getByLabel("Lossless.dll");
    await path.fill(dll);
    await path.press("Enter");
    await expect(panel.getByText("This copy of Lossless Scaling has no LSFG 4. Update Lossless Scaling to use it.")).toBeVisible();
    await path.fill("");
    await path.press("Enter");
    await expect(panel.getByText("This copy of Lossless Scaling has no LSFG 4.")).toHaveCount(0);
  }

  await version(panel, "3.1").click();
  await expect(performance).toBeChecked();
  await expect.poll(async () => (await stored("interpolation.json")).lsfgVersion).toBe("3.1");
  await panel.getByRole("radio", { name: "open-svpflow" }).click();
  await expect(panel.getByRole("radiogroup", { name: "LSFG version" })).toHaveCount(0);
  await expect.poll(async () => (await stored("interpolation.json")).engine).toBe("svpflow");
});

for (const look of OTHER_LOOKS) {
  test(`the version of LSFG can be chosen, in ${look}`, async ({ page }) => {
    await writeFile(settingsFile(), JSON.stringify({ engine: "lsfg", target: "60" }));
    await chooseLook(page, look);
    const panel = await motionPanel(page);
    await expect(version(panel, "3.1")).toBeChecked();
    await version(panel, "4").click();
    await expect(version(panel, "4")).toBeChecked();
    await expect(panel.getByText("Performance mode")).toHaveCount(0);
    await expect.poll(async () => (await stored("interpolation.json")).lsfgVersion).toBe("4");
    await writeFile(settingsFile(), JSON.stringify({ target: "60" }));
  });
}

for (const look of ["classic", ...OTHER_LOOKS] as const) {
  test(`RIFE has only a detail to choose, in ${look}`, async ({ page }) => {
    await writeFile(settingsFile(), JSON.stringify({ target: "60" }));
    await chooseLook(page, look);
    const panel = await motionPanel(page);
    await panel.getByRole("radiogroup", { name: "Engine" }).getByRole("radio", { name: "RIFE" }).click();
    await expect(panel.getByRole("combobox", { name: "Motion detail" })).toContainText("Auto");
    for (const name of ["Quality", "LSFG version"]) await expect(panel.getByRole("radiogroup", { name })).toHaveCount(0);
    await expect(panel.getByText("All open-svpflow settings")).toHaveCount(0);
    await expect(panel.getByText("RIFE isn't part of this build.")).toHaveCount(rifeBuilt ? 0 : 1);
    await panel.getByRole("combobox", { name: "Motion detail" }).click();
    await page.getByRole("option", { name: "Up to 540p" }).click();
    await expect.poll(async () => (({ engine, rifeDetail }) => ({ engine, rifeDetail }))(await stored("interpolation.json"))).toEqual({ engine: "rife4", rifeDetail: 540 });
    await page.reload();
    await expect(panel.getByRole("combobox", { name: "Motion detail" })).toContainText("Up to 540p");
    await writeFile(settingsFile(), JSON.stringify({ target: "60" }));
  });
}

test("RIFE is chosen in the player and smooths the video while it plays", async ({ page }) => {
  test.skip(!rifeBuilt, "Needs `npm run build:rife`.");
  test.slow();
  const short = "Video/1800000000000000004_1.mp4";
  makeVideo(short, 6);
  await writeFile(settingsFile(), JSON.stringify({ target: "60" }));
  await open(page, short);
  await turnOn(page);
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "Motion settings" }).click();
  const picker = dialog.getByRole("menu", { name: "Motion settings" });
  await picker.getByRole("menuitem", { name: /^Algorithm/ }).click();
  const rife = picker.getByRole("menuitemradio", { name: /^RIFE/ });
  await rife.click();
  await expect(rife).toBeChecked();
  const kept = async () => {
    const answer = await (await page.request.get("/api/smooth/library")).json();
    return (answer.library.items as { path: string; state: string; madeWith: string }[]).filter((item) => item.path === short && item.state === "saved").map((item) => item.madeWith);
  };
  await expect.poll(kept, { timeout: 30_000 }).toContain("RIFE, 60 fps");
  await src(page).toMatch(/^blob:|api\/smooth\/file/);
  await expect(dialog.getByText("Couldn't load this file.")).toHaveCount(0);
  await writeFile(settingsFile(), JSON.stringify({ target: "60" }));
});

test("the player's motion menu switches between LSFG 3.1 and 4 while a video plays, and a kept copy says which made it", async ({ page }) => {
  test.slow();
  const short = "Video/1800000000000000003_1.mp4";
  makeVideo(short, 6);
  await writeFile(settingsFile(), JSON.stringify({ target: "60" }));
  await open(page, short);
  await turnOn(page);
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "Motion settings" }).click();
  const picker = dialog.getByRole("menu", { name: "Motion settings" });
  await picker.getByRole("menuitem", { name: /^Algorithm/ }).click();
  await expect(picker.getByRole("menuitemradio", { name: /^Block search/ })).toBeVisible();
  const choice = (name: RegExp) => picker.getByRole("menuitemradio", { name });
  // Not offered at all without the user's own Lossless Scaling.
  test.skip((await choice(/^LSFG/).count()) === 0, "Needs `npm run build:lsfg` and Lossless Scaling.");
  const madeWith = async () => {
    const answer = await (await page.request.get("/api/smooth/library")).json();
    return (answer.library.items as { path: string; state: string; madeWith: string }[]).filter((item) => item.path === short && item.state === "saved").map((item) => item.madeWith);
  };
  for (const [name, made] of [[/^LSFG 3\.1/, "LSFG 3.1 100%, 60 fps"], [/^LSFG 4/, "LSFG 4 100%, 60 fps"]] as const) {
    await choice(name).click();
    await expect(choice(name)).toBeChecked();
    await expect.poll(madeWith, { timeout: 30_000 }).toContain(made);
    await src(page).toMatch(/^blob:|api\/smooth\/file/);
    await expect(dialog.getByText("Couldn't load this file.")).toHaveCount(0);
  }
  await writeFile(settingsFile(), JSON.stringify({ target: "60" }));
});

// The kit's stylesheet for menus arrives with the first glass menu opened and stays for the life of the page, so the
// order matters: a menu elsewhere first, then the player's list, without a reload in between. Pickers in bars open glass lists.
test("the player's motion menu can be read after a glass menu has been open elsewhere", async ({ page }) => {
  // Every browser of these tests starts with an empty shader cache, and compiles the glass for up to 40 s.
  test.setTimeout(180_000);
  // The library lists an account that has a download record.
  await writeFile(mediaPath(account, "archive.sqlite3"), "");
  await chooseLook(page, "glass");
  await page.goto("/library");
  // Until the glass of the list is compiled, the painted one opens in its place.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await page.getByRole("combobox", { name: "Sort accounts" }).click();
    await expect(page.locator("[data-glass-popup]").getByRole("listbox")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 90_000 });
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-glass-popup]")).toBeHidden();
  // By its cover: the page being left can still list a processed video, whose link opens the player.
  await page.locator(`[data-album-id="${account}"]`).getByRole("link").first().click();
  await page.locator("button[data-index]").first().click();

  const dialog = dialogOf(page);
  // The controls leave a playing video that nobody points at, and a slow start can take longer than that.
  await expect(async () => {
    await page.mouse.move(400, 300);
    await page.mouse.move(440, 340);
    await dialog.getByRole("button", { name: "Motion settings" }).click({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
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

test("the Motion settings open what a retired engine saved, and keep a choice and the cache's limits", async ({ page }) => {
  await writeFile(join(process.env.GATHER_HOME!, "interpolation.json"), JSON.stringify({ engine: "rife", rifeModel: "4.25", target: "120" }));
  const panel = await motionPanel(page);
  await expect(panel.getByRole("radio", { name: "open-svpflow" })).toBeChecked();
  await expect(panel.getByRole("radio")).toHaveCount(6);
  await expect(panel.getByRole("combobox", { name: "Frame rate" })).toContainText("120 fps");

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
  await expect.poll(() => stored("smooth-cache.json")).toEqual({ keep: true, finishInBackground: true, keepSpeeds: false, limitGB: 2.5, days: 3 });

  await page.reload();
  await expect(panel.getByText("of 2.5 GB used")).toBeVisible();
  await expect(panel.getByRole("radio", { name: "Fast" })).toBeChecked();
  await expect(method).toContainText("23");
  await show.click();
  await expect(cover).toHaveValue("80");
});
