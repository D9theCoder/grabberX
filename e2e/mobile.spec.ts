import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Browser, CDPSession, Locator, Page } from "@playwright/test";

/**
 * Drives the mobile gallery end to end: turn sharing on in Settings, pair a "phone" (a second browser
 * context with its own cookies) through the pairing link, browse, and check that the gateway answers 404
 * for every desktop route. It turns sharing off and removes the phone afterwards.
 *
 * It runs through `npm run test:e2e:mobile` (see playwright.mobile.config.ts): a production build on spare
 * ports with its own state and media folders, so nothing here touches the real library.
 */
const MOBILE_PORT = process.env.GATHER_MOBILE_PORT ?? "3411";
const GATEWAY = `http://127.0.0.1:${MOBILE_PORT}`;
const ACCOUNT = "example_mobile_e2e";
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
/** Post ids are snowflakes, so these all date from June 2024. */
const photo = (index: number, part = 1) => `180000000000000000${index}_${part}.png`;
const FAKE_VIDEO = "1800000000000009999_1.mp4";
const CLIPS = ["1800000000000009001_1.webm", "1800000000000009002_1.webm"] as const;
/** Older than the other photos, so it sorts last. */
const DAMAGED = "1700000000000000000_1.png";

async function sharingSwitch(page: Page) {
  return page.getByRole("switch", { name: "Share the gallery on my network" });
}

async function cleanUp(page: Page) {
  await page.goto("/settings");
  const toggle = await sharingSwitch(page);
  if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const offlineToggle = page.getByRole("switch", { name: "Allow offline sync on paired phones" });
  if ((await offlineToggle.getAttribute("aria-checked")) === "true") await offlineToggle.click();
  await expect(offlineToggle).toHaveAttribute("aria-checked", "false");
  const remove = page.getByRole("button", { name: "Remove", exact: true });
  while ((await remove.count()) > 0) {
    await remove.first().click();
    await page.waitForTimeout(300);
  }
  await expect(page.getByRole("button", { name: "Remove all" })).toHaveCount(0);
}

type Point = { x: number; y: number };

/** One finger from `from` to `to`, as a touch screen would send it. */
async function swipe(cdp: CDPSession, from: Point, to: Point) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...from, id: 1 }] });
  for (let step = 1; step <= 8; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: from.x + ((to.x - from.x) * step) / 8, y: from.y + ((to.y - from.y) * step) / 8, id: 1 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function centerOf(locator: Locator): Promise<Point> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const imageLoaded = (img: Locator) => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0);

/** Turns sharing on and returns a pairing link, or skips the test on a machine with no private network. */
async function pairingLink(page: Page): Promise<string> {
  const toggle = await sharingSwitch(page);
  if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  const noNetwork = page.getByText("No network found");
  const pairButton = page.getByRole("button", { name: /Pair a phone|Make a new code/ });
  await expect(pairButton.or(noNetwork)).toBeVisible();
  test.skip(await noNetwork.isVisible(), "this machine has no private network address");

  await pairButton.click();
  await page.getByText("Can't scan? Use the link instead").click();
  return (await page.getByTestId("pairing-link").textContent()) ?? "";
}

function newPhone(browser: Browser) {
  return browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true });
}

/** Flips a per-phone permission on the PC. */
async function setPermission(page: Page, name: string, on: boolean) {
  await page.reload();
  const toggle = page.getByRole("switch", { name });
  await expect(toggle).toHaveAttribute("aria-checked", String(!on));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

/** Presses the viewer's star and waits for the PC to answer. */
async function pressStar(mobile: Page, viewer: Locator) {
  await Promise.all([
    mobile.waitForResponse((res) => res.url().endsWith("/m/api/favorites") && res.request().method() === "POST" && res.ok()),
    viewer.getByRole("button", { name: "Favorite" }).click(),
  ]);
}

test.describe("mobile gallery", () => {
  test.describe.configure({ mode: "serial" });
  const mediaRoot = process.env.GATHER_MEDIA_ROOT ?? process.cwd();

  test.beforeAll(async () => {
    const dir = join(mediaRoot, ACCOUNT, "Image", "2025");
    await mkdir(dir, { recursive: true });
    await mkdir(join(mediaRoot, ACCOUNT, "Video"), { recursive: true });
    await writeFile(join(mediaRoot, ACCOUNT, "archive.sqlite3"), "");
    for (let index = 0; index < 5; index++) await writeFile(join(dir, photo(index)), PNG_1X1);
    // One post with two files.
    await writeFile(join(dir, photo(2, 2)), PNG_1X1);
    await writeFile(join(mediaRoot, ACCOUNT, "Video", FAKE_VIDEO), Buffer.alloc(2048, 7));
    // Two tiny playable clips for the viewer's own controls.
    await mkdir(join(mediaRoot, ACCOUNT, "Clips"), { recursive: true });
    const clip = await readFile(join(process.cwd(), "e2e", "fixtures", "clip.webm"));
    for (const name of CLIPS) await writeFile(join(mediaRoot, ACCOUNT, "Clips", name), clip);
  });

  test.afterAll(async () => {
    await rm(join(mediaRoot, ACCOUNT), { recursive: true, force: true });
  });

  test("pairs a phone, browses and favorites, and refuses desktop routes", async ({ page, browser }) => {
    test.setTimeout(180_000);
    // A run that was cut short can leave a phone behind in the temp state; start from none.
    await cleanUp(page);
    await page.goto("/settings");
    await page.waitForLoadState("networkidle");
    try {
      const link = await pairingLink(page);
      expect(link).toMatch(new RegExp(`^http://[0-9.]+:${MOBILE_PORT}/m/pair#[a-z2-7]{26}$`));
      await page.getByRole("radiogroup", { name: "Connection mode" }).getByRole("radio", { name: "HTTPS (installable PWA)" }).click();
      const httpsLink = (await page.getByTestId("pairing-link").textContent()) ?? "";
      expect(httpsLink).toMatch(new RegExp(`^https://[0-9.]+:${MOBILE_PORT}/m/pair#[a-z2-7]{26}$`));
      const hash = new URL(link).hash;

      const phone = await newPhone(browser);
      const mobile = await phone.newPage();
      const errors: Error[] = [];
      mobile.on("pageerror", (error) => errors.push(error));

      const caCertRes = await phone.request.get(`${GATEWAY}/m/ca.crt`);
      expect(caCertRes.status()).toBe(200);
      expect(caCertRes.headers()["content-type"]).toBe("application/x-x509-ca-cert");

      const video = `${GATEWAY}/api/media?account=${ACCOUNT}&path=Video/${FAKE_VIDEO}`;
      const favoriteBody = { account: ACCOUNT, keys: ["1800000000000000000"], on: true };
      expect((await phone.request.get(`${GATEWAY}/m`)).status()).toBe(401);
      expect((await phone.request.get(video)).status()).toBe(401);
      expect((await phone.request.get(`${GATEWAY}/m/api/favorites`)).status()).toBe(401);
      expect((await phone.request.post(`${GATEWAY}/m/api/favorites`, { data: favoriteBody })).status()).toBe(401);

      await mobile.goto(`https://127.0.0.1:${MOBILE_PORT}/m/pair${hash}`);
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
      await mobile.goto(`${GATEWAY}/m`);
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
      expect(mobile.url()).toBe(`${GATEWAY}/m`);
      await expect(mobile.getByRole("navigation", { name: "Main" }).getByRole("link")).toHaveText(["Library", "Favorites", "Download", "History"]);

      // The code is spent.
      expect((await phone.request.post(`${GATEWAY}/m/api/pair`, { data: { token: hash.slice(1) } })).status()).toBe(401);

      // An account is one stream of files, whatever folders hold them.
      await mobile.getByRole("link", { name: ACCOUNT }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: ACCOUNT })).toBeVisible();
      const tiles = mobile.locator("button[data-index]");
      await expect(tiles).toHaveCount(8);
      await expect(mobile.getByRole("button", { name: `${photo(2)}, 2 files` })).toBeVisible();
      expect(await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await expect.poll(() => imageLoaded(mobile.getByRole("button", { name: photo(0) }).locator("img"))).toBe(true);
      // A link to a folder it used to show lands on the account.
      await mobile.goto(`${GATEWAY}/m/${ACCOUNT}/Image/2025`);
      await expect(mobile).toHaveURL(`${GATEWAY}/m/${ACCOUNT}`);

      // Filter and sort.
      const choose = async (label: string) => {
        await mobile.getByRole("button", { name: "Filter and sort" }).click();
        await mobile.getByRole("menuitemcheckbox", { name: label, exact: true }).click();
        await expect(mobile.getByRole("menu")).toHaveCount(0);
      };
      await choose("Photos");
      await expect(tiles).toHaveCount(5);
      await choose("Videos");
      await expect(tiles).toHaveCount(3);
      await choose("Favorites");
      await expect(mobile.getByText("Nothing matches this filter.")).toBeVisible();
      await choose("All");
      await choose("Oldest");
      await expect(tiles.first()).toHaveAttribute("aria-label", photo(0));

      // The viewer: swipe sideways for the next file.
      const viewer = mobile.getByRole("dialog");
      const stage = viewer.getByTestId("viewer-stage");
      const actions = viewer.getByRole("toolbar", { name: "File actions" });
      await tiles.first().click();
      await expect(viewer).toHaveAccessibleName(`${photo(0)}, 1 of 9`);
      await expect(viewer.getByRole("button", { name: "Previous" })).toHaveCount(0);
      await expect(viewer.getByRole("button", { name: "Next" })).toHaveCount(0);
      await expect(viewer.getByRole("button", { name: "Close", exact: true })).toBeVisible();
      await expect(actions.getByRole("button", { name: "Download" })).toBeEnabled();
      await expect(actions.getByRole("button", { name: "Details" })).toBeVisible();
      // This phone may not change favorites yet.
      await expect(actions.getByRole("button", { name: "Favorite" })).toBeDisabled();

      const cdp = await phone.newCDPSession(mobile);
      await swipe(cdp, { x: 320, y: 450 }, { x: 90, y: 450 });
      await expect(viewer).toHaveAccessibleName(`${photo(1)}, 2 of 9`);
      await viewer.getByRole("button", { name: "File 3", exact: true }).click();
      await expect(viewer).toHaveAccessibleName(`${photo(2)}, 3 of 9`);
      await expect(viewer).toContainText("1 of 2");

      // Pinch-to-zoom scales the media element directly rather than zooming the web page viewport.
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { x: 170, y: 450, id: 1 },
          { x: 250, y: 450, id: 2 },
        ],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: 110, y: 450, id: 1 },
          { x: 310, y: 450, id: 2 },
        ],
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      const photoScale = () => stage.locator('img[alt]:not([alt=""])').evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
      await expect.poll(photoScale).toBeGreaterThan(1.1);
      expect(await mobile.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
      // Nothing is laid over the picture while it is zoomed: no readout and no reset button.
      await expect(viewer.getByRole("button", { name: "Reset zoom" })).toHaveCount(0);
      await mobile.keyboard.press("0");
      await expect.poll(photoScale).toBeCloseTo(1, 2);

      // A tap hides the bars on a photo and a second tap brings them back.
      await mobile.touchscreen.tap(206, 300);
      await expect(actions).toHaveCSS("opacity", "0");
      await mobile.touchscreen.tap(206, 300);
      await expect(actions).toHaveCSS("opacity", "1");

      // Swipe up for details, down to put them away, down again to close.
      await swipe(cdp, { x: 206, y: 600 }, { x: 206, y: 380 });
      await expect(viewer).toContainText("Dimensions");
      await expect(viewer).toContainText(photo(2));
      await swipe(cdp, { x: 206, y: 250 }, { x: 206, y: 470 });
      await expect(viewer.getByText("Dimensions")).toHaveCount(0);
      await swipe(cdp, { x: 206, y: 300 }, { x: 206, y: 520 });
      await expect(viewer).toHaveCount(0);

      // One file downloads from the viewer; Back closes the viewer and stays on the account.
      await tiles.first().click();
      await actions.getByRole("button", { name: "Details" }).click();
      await expect(viewer).toContainText(photo(0));
      const [single] = await Promise.all([mobile.waitForEvent("download"), actions.getByRole("button", { name: "Download" }).click()]);
      expect(single.suggestedFilename()).toBe(photo(0));
      await mobile.goBack();
      await expect(viewer.getByText("Dimensions")).toHaveCount(0);
      await mobile.goBack();
      await expect(viewer).toHaveCount(0);
      expect(mobile.url()).toBe(`${GATEWAY}/m/${ACCOUNT}`);

      // A press shorter than the hold is a tap: it opens the viewer and selects nothing.
      const bar = mobile.getByRole("toolbar", { name: "Selection" });
      const start = await centerOf(tiles.nth(0));
      const end = await centerOf(tiles.nth(2));
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...start, id: 1 }] });
      await mobile.waitForTimeout(250);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(viewer).toHaveAccessibleName(`${photo(0)}, 1 of 9`);
      await viewer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(viewer).toHaveCount(0);
      await expect(bar).toHaveCount(0);

      // Hold on a tile and drag to select a block.
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...start, id: 1 }] });
      await mobile.waitForTimeout(650);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...end, id: 1 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(bar).toContainText("3 selected");
      await expect(viewer).toHaveCount(0);
      for (const at of [0, 1, 2]) await expect(tiles.nth(at)).toHaveAttribute("aria-pressed", "true");
      await expect(bar.getByRole("button", { name: "Favorite" })).toBeDisabled();
      await mobile.getByRole("button", { name: "Select all" }).click();
      await expect(bar).toContainText("8 selected");
      await mobile.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(bar).toHaveCount(0);

      // In select mode a sideways slide selects at once, with no hold.
      const select = mobile.getByRole("button", { name: "Select", exact: true });
      const cancel = mobile.getByRole("button", { name: "Cancel", exact: true });
      await select.click();
      await expect(bar).toContainText("Select items");
      await swipe(cdp, await centerOf(tiles.nth(0)), await centerOf(tiles.nth(1)));
      await expect(bar).toContainText("2 selected");
      await cancel.click();
      await expect(bar).toHaveCount(0);

      // A vertical swipe in select mode scrolls and selects nothing.
      await select.click();
      await mobile.setViewportSize({ width: 412, height: 420 });
      await expect.poll(() => mobile.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeGreaterThan(50);
      await tiles.nth(0).evaluate((element) => element.scrollIntoView({ block: "center" }));
      const scrolled = await mobile.evaluate(() => window.scrollY);
      const swipeStart = await centerOf(tiles.nth(0));
      await swipe(cdp, swipeStart, { x: swipeStart.x, y: swipeStart.y - 150 });
      await expect.poll(() => mobile.evaluate(() => window.scrollY)).toBeGreaterThan(scrolled);
      await expect(bar).toContainText("Select items");
      await mobile.setViewportSize({ width: 412, height: 915 });
      await mobile.evaluate(() => window.scrollTo(0, 0));

      // Several files come back as one zip.
      await tiles.nth(2).click();
      await tiles.nth(3).click();
      await expect(bar).toContainText("2 selected");
      const [zip] = await Promise.all([mobile.waitForEvent("download"), bar.getByRole("button", { name: "Download" }).click()]);
      expect(zip.suggestedFilename()).toMatch(/\.zip$/);
      await cancel.click();
      await expect(bar).toHaveCount(0);

      // The zip request is read only, needs the session and the phone's own page, and cannot leave the library.
      const zipForm = { account: ACCOUNT, path: "Image/2025", name: "1800000000000000000_1.png" };
      const okZip = await phone.request.post(`${GATEWAY}/api/media/zip`, { form: zipForm });
      expect(okZip.status()).toBe(200);
      expect(okZip.headers()["content-type"]).toBe("application/zip");
      expect((await phone.request.post(`${GATEWAY}/api/media/zip`, { form: zipForm, headers: { origin: "http://evil.example" } })).status()).toBe(403);
      expect((await phone.request.post(`${GATEWAY}/api/media/zip`, { form: { account: ACCOUNT, path: "..", name: "package.json" } })).status()).toBeGreaterThanOrEqual(400);
      expect((await phone.request.post(`${GATEWAY}/api/media/zip`, { form: { account: "src", path: "", name: "package.json" } })).status()).toBeGreaterThanOrEqual(400);

      // Range requests pass through; anything outside the library does not.
      const partial = await phone.request.get(video, { headers: { range: "bytes=0-99" } });
      expect(partial.status()).toBe(206);
      expect(partial.headers()["content-range"]).toBe("bytes 0-99/2048");
      for (const target of [`account=src&path=package.json`, `account=${ACCOUNT}&path=archive.sqlite3`]) {
        expect((await phone.request.get(`${GATEWAY}/api/media?${target}`)).status(), target).toBeGreaterThanOrEqual(400);
      }

      // A video with no captured poster still shows a first frame on the phone: the tile falls back to a muted
      // preview instead of staying blank, and never uploads a poster through the read-only gateway.
      expect((await phone.request.get(`${video}&thumb=480`)).status()).toBe(404);
      await mobile.goto(`${GATEWAY}/m/${ACCOUNT}`);
      const videoTile = mobile.getByRole("button", { name: FAKE_VIDEO });
      await expect(videoTile.locator("video")).toHaveCount(1);
      await expect(videoTile.locator("video")).toHaveAttribute("preload", "metadata");
      await videoTile.click();
      const activeClip = () => stage.locator("video[preload=auto]");
      const videoMenu = async () => {
        await viewer.getByRole("button", { name: "Video options" }).click();
        return {
          loop: mobile.getByRole("menuitemcheckbox", { name: "Loop" }),
          autoplay: mobile.getByRole("menuitemcheckbox", { name: "Autoplay" }),
        };
      };
      let items = await videoMenu();
      await expect(items.loop).toHaveAttribute("aria-checked", "false");
      await expect(items.autoplay).toHaveAttribute("aria-checked", "false");
      await items.loop.click();
      items = await videoMenu();
      await items.autoplay.click();
      items = await videoMenu();
      await expect(items.loop).toHaveAttribute("aria-checked", "true");
      await expect(items.autoplay).toHaveAttribute("aria-checked", "true");
      // Back closes the menu, not the viewer.
      await mobile.goBack();
      await expect(mobile.getByRole("menu")).toHaveCount(0);
      await expect(activeClip()).toHaveAttribute("loop", "");
      await mobile.keyboard.press("+");
      const clipScale = () => activeClip().evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
      await expect.poll(clipScale).toBeGreaterThan(1.4);
      await expect(viewer.getByRole("button", { name: "Reset zoom" })).toHaveCount(0);
      await mobile.keyboard.press("0");
      await expect.poll(clipScale).toBeCloseTo(1, 2);
      await viewer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(viewer).toHaveCount(0);

      // The viewer's own video controls, on real clips. Autoplay was switched on above and is remembered, so
      // the first clip plays as soon as it opens.
      await mobile.getByRole("button", { name: CLIPS[1] }).click();
      await expect(viewer).toHaveAccessibleName(`${CLIPS[1]}, 2 of 9`);
      await expect.poll(() => activeClip().evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);
      await expect(activeClip()).not.toHaveAttribute("controls", /.*/);
      const controls = viewer.getByRole("group", { name: "Video controls" });
      await expect(controls).toBeVisible();

      // Fullscreen leaves only the picture and its control bar.
      const chrome = [
        viewer.getByRole("button", { name: "Close", exact: true }),
        viewer.getByRole("button", { name: "File 2", exact: true }),
        viewer.getByRole("toolbar", { name: "File actions" }),
      ];
      await viewer.getByRole("button", { name: "Fullscreen", exact: true }).click();
      for (const part of chrome) await expect(part).toHaveCount(0);
      await expect(controls).toBeVisible();

      // Bars hidden on a photo must not follow back to the video: the control bar is the way out.
      const photoBars = viewer.getByRole("toolbar", { name: "File actions" });
      let steps = 0;
      while ((await photoBars.count()) === 0 && steps < 9) {
        await mobile.keyboard.press("ArrowRight");
        steps++;
      }
      await expect(photoBars).toBeVisible();
      await mobile.getByTestId("viewer-stage").click();
      await expect(photoBars).toHaveCSS("opacity", "0");
      for (let step = 0; step < steps; step++) await mobile.keyboard.press("ArrowLeft");
      await expect(viewer).toHaveAccessibleName(`${CLIPS[1]}, 2 of 9`);
      await expect(controls.locator("..")).toHaveCSS("opacity", "1");
      await viewer.getByRole("button", { name: "Exit fullscreen" }).click();
      for (const part of chrome) await expect(part).toBeVisible();
      // The bars are still off, so tap them back on at the photo for what follows.
      for (let step = 0; step < steps; step++) await mobile.keyboard.press("ArrowRight");
      await mobile.getByTestId("viewer-stage").click();
      await expect(photoBars).toHaveCSS("opacity", "1");
      for (let step = 0; step < steps; step++) await mobile.keyboard.press("ArrowLeft");
      await expect.poll(() => activeClip().evaluate((el: HTMLVideoElement) => el.duration)).toBeGreaterThan(5);
      await activeClip().evaluate((el: HTMLVideoElement) => {
        el.pause();
        el.currentTime = 6;
      });

      // A double tap on the right third skips 5 seconds forward, the left third back; neither plays nor pauses.
      const stageBox = (await stage.boundingBox())!;
      const tapStage = (fraction: number) => mobile.touchscreen.tap(stageBox.x + stageBox.width * fraction, stageBox.y + stageBox.height * 0.4);
      await tapStage(0.9);
      await tapStage(0.9);
      await expect.poll(() => activeClip().evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(11, 0);
      await tapStage(0.1);
      await tapStage(0.1);
      await expect.poll(() => activeClip().evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(6, 0);
      expect(await activeClip().evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);

      // Speed and mute set here must survive a swipe: the next slide swaps its source when it becomes active.
      await viewer.getByRole("button", { name: "Playback speed" }).click();
      const speedSlider = viewer.getByRole("slider", { name: "Playback speed" });
      await speedSlider.focus();
      await mobile.keyboard.press("Home");
      await mobile.keyboard.press("ArrowRight");
      await mobile.keyboard.press("ArrowRight");
      await expect.poll(() => activeClip().evaluate((el: HTMLVideoElement) => el.playbackRate)).toBe(0.5);
      await viewer.getByRole("button", { name: "Mute" }).click();
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: stageBox.x + stageBox.width - 40, y: stageBox.y + 80, id: 1 }],
      });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: stageBox.x + stageBox.width - 40 - ((stageBox.width - 80) * step) / 8, y: stageBox.y + 80, id: 1 }],
        });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(viewer).toHaveAccessibleName(`${CLIPS[0]}, 3 of 9`);
      await expect.poll(() => activeClip().evaluate((el: HTMLVideoElement) => el.playbackRate)).toBe(0.5);
      expect(await activeClip().evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
      await viewer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(viewer).toHaveCount(0);

      // Everything on the desktop is closed to the phone, writes included.
      for (const path of ["/", "/settings", "/library", "/history", "/api/runs", "/api/open-folder", "/api/health", "/api/media/zip", "/api/media/dims"]) {
        expect((await phone.request.get(`${GATEWAY}${path}`)).status(), path).toBe(404);
      }
      expect((await phone.request.post(`${GATEWAY}/m`, { data: {} })).status()).toBe(404);
      expect((await phone.request.post(`${GATEWAY}/api/media/poster?account=a&path=b.mp4`, { data: "x" })).status()).toBe(404);

      // Favorites are read-only until the PC allows this phone to change them.
      const access = await phone.request.get(`${GATEWAY}/m/api/favorites`);
      expect(await access.json()).toMatchObject({ canFavorite: false });
      const refused = await phone.request.post(`${GATEWAY}/m/api/favorites`, { data: favoriteBody, headers: { origin: GATEWAY } });
      expect(refused.status()).toBe(403);
      expect((await refused.json()).error).toContain("Can change favorites");
      expect((await phone.request.delete(`${GATEWAY}/m/api/favorites`)).status()).toBe(404);
      // Everything above only read: no phone page has written favorites, marks or resume points.
      expect(existsSync(join(process.env.GATHER_HOME!, "gallery.json"))).toBe(false);
      expect(errors).toEqual([]);

      // The desktop lists the phone and can let it change favorites.
      await page.reload();
      await expect(page.getByLabel("Phone name")).toHaveCount(1);
      await setPermission(page, "Can change favorites", true);
      expect(
        (await phone.request.post(`${GATEWAY}/m/api/favorites`, { data: favoriteBody, headers: { origin: "http://evil.example" } })).status(),
      ).toBe(403);
      for (const [data, status] of [
        [{ ...favoriteBody, account: "src" }, 400],
        [{ ...favoriteBody, account: "nobody_here" }, 404],
        [{ ...favoriteBody, keys: "1800000000000000000" }, 400],
      ] as const) {
        const res = await phone.request.post(`${GATEWAY}/m/api/favorites`, { data, headers: { origin: GATEWAY } });
        expect(res.status(), JSON.stringify(data)).toBe(status);
      }

      await mobile.goto(`${GATEWAY}/m/${ACCOUNT}`);
      const first = mobile.getByRole("button", { name: photo(0) });
      await first.click();
      const star = viewer.getByRole("button", { name: "Favorite" });
      await expect(star).toBeEnabled();
      await expect(star).toHaveAttribute("aria-pressed", "false");
      await pressStar(mobile, viewer);
      await expect(star).toHaveAttribute("aria-pressed", "true");
      await viewer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(first).toContainText("Favorite");

      // Select mode stars several posts at once.
      await select.click();
      await mobile.getByRole("button", { name: photo(3) }).click();
      await mobile.getByRole("button", { name: photo(4) }).click();
      await Promise.all([
        mobile.waitForResponse((res) => res.url().endsWith("/m/api/favorites") && res.request().method() === "POST" && res.ok()),
        bar.getByRole("button", { name: "Favorite" }).click(),
      ]);
      await expect(bar).toHaveCount(0);

      const tabs = mobile.getByRole("navigation", { name: "Main" });
      await tabs.getByRole("link", { name: "Favorites" }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: "Favorites" })).toBeVisible();
      await expect(mobile.getByText("3 posts")).toBeVisible();
      await expect(tiles).toHaveCount(3);
      // Back restores the account from the router's cache; its stars must still be current.
      await mobile.goBack();
      await expect(mobile.getByRole("heading", { level: 1, name: ACCOUNT })).toBeVisible();
      for (const at of [0, 3, 4]) await expect(mobile.getByRole("button", { name: photo(at) })).toContainText("Favorite");
      await tabs.getByRole("link", { name: "Favorites" }).click();
      await expect(tiles).toHaveCount(3);
      await tiles.first().click();
      await pressStar(mobile, viewer);
      // The file leaves the list and the viewer shows the one now in its place.
      await expect(viewer).toHaveAccessibleName(`${photo(3)}, 1 of 2`);
      await viewer.getByRole("button", { name: "Close", exact: true }).click();
      await expect(mobile.getByText("2 posts")).toBeVisible();

      await setPermission(page, "Can change favorites", false);
      await mobile.reload();
      await tiles.first().click();
      await expect(star).toBeDisabled();
      expect(errors).toEqual([]);
      await mobile.goto(`${GATEWAY}/m`);

      // PWA: manifest, active service worker controlling /m, in-app install prompt, and offline fallback.
      const manifestRes = await phone.request.get(`${GATEWAY}/manifest.webmanifest`);
      expect(manifestRes.status()).toBe(200);
      expect(await manifestRes.json()).toMatchObject({
        id: "/m",
        name: "grabberX gallery",
        start_url: "/m",
        scope: "/m",
        display: "standalone",
      });
      await expect
        .poll(() =>
          mobile.evaluate(async () => {
            if (!("serviceWorker" in navigator)) return null;
            const reg = await navigator.serviceWorker.ready;
            return {
              scope: new URL(reg.scope).pathname,
              controlled: Boolean(navigator.serviceWorker.controller),
            };
          }),
        )
        .toEqual({ scope: "/m", controlled: true });

      await mobile.evaluate(() => {
        const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
          prompt: () => Promise<void>;
          userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
        };
        (window as unknown as { __promptCalled?: boolean }).__promptCalled = false;
        event.prompt = async () => {
          (window as unknown as { __promptCalled?: boolean }).__promptCalled = true;
        };
        event.userChoice = Promise.resolve({ outcome: "accepted", platform: "web" });
        window.dispatchEvent(event);
      });
      const installRegion = mobile.getByRole("region", { name: "Install app" });
      await expect(installRegion).toBeVisible();
      await installRegion.getByRole("button", { name: "Install app" }).click();
      await expect(installRegion).toHaveCount(0);
      expect(await mobile.evaluate(() => (window as unknown as { __promptCalled?: boolean }).__promptCalled)).toBe(true);

      await phone.setOffline(true);
      // The service worker can take a moment to see the emulated outage, and until then a reload is answered live.
      await expect(async () => {
        await mobile.reload();
        await expect(mobile.getByRole("heading", { level: 1, name: /Can.t reach your PC/ })).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      await phone.setOffline(false);
      await mobile.getByRole("button", { name: "Try again" }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

      mobile.on("dialog", (dialog) => void dialog.accept());
      await mobile.getByRole("button", { name: "Offline on this phone" }).click();
      await mobile.getByRole("button", { name: "Forget this phone" }).click();
      await expect.poll(async () => (await phone.request.get(`${GATEWAY}/m`)).status()).toBe(401);
      await phone.close();
    } finally {
      await cleanUp(page);
    }
  });

  test("opt-in remote downloads and PWA share target", async ({ page, browser }) => {
    await cleanUp(page);
    await page.goto("/settings");
    await page.waitForLoadState("networkidle");
    const toggle = await sharingSwitch(page);
    let phone: Awaited<ReturnType<typeof browser.newContext>> | undefined;
    try {
      if ((await toggle.getAttribute("aria-checked")) !== "true") await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");

      const noNetwork = page.getByText("No network found");
      const pairButton = page.getByRole("button", { name: /Pair a phone|Make a new code/ });
      await expect(pairButton.or(noNetwork)).toBeVisible();
      test.skip(await noNetwork.isVisible(), "this machine has no private network address");

      await pairButton.click();
      await page.getByText("Can't scan? Use the link instead").click();
      const link = (await page.getByTestId("pairing-link").textContent()) ?? "";
      const hash = new URL(link).hash;

      // Unpaired request to /m/share must be rejected with 401.
      const unpaired = await browser.newContext({ ignoreHTTPSErrors: true });
      expect((await unpaired.request.get(`${GATEWAY}/m/share?text=https%3A%2F%2Fx.com%2Falice%2Fstatus%2F123`)).status()).toBe(401);
      await unpaired.close();

      phone = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true });
      const mobile = await phone.newPage();
      const errors: Error[] = [];
      mobile.on("pageerror", (error) => errors.push(error));

      await mobile.goto(`${GATEWAY}/m/pair${hash}`);
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

      // Manifest advertises share_target for /m/share.
      const manifestRes = await phone.request.get(`${GATEWAY}/manifest.webmanifest`);
      expect(manifestRes.status()).toBe(200);
      expect(await manifestRes.json()).toMatchObject({
        share_target: {
          action: "/m/share",
          method: "GET",
          params: { title: "title", text: "text", url: "url" },
        },
      });

      // Default device has Can start downloads OFF.
      await mobile.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Download" }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: "Download" })).toBeVisible();
      await expect(mobile.getByText("Downloads are off for this phone")).toBeVisible();
      const submitBtn = mobile.getByRole("button", { name: "Download", exact: true });
      await expect(submitBtn).toBeDisabled();
      expect((await submitBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(
        (
          await phone.request.post(`${GATEWAY}/m/api/downloads`, {
            data: { mode: "account", account: "alice_e2e", kind: "both" },
          })
        ).status(),
      ).toBe(403);

      // Enable Can start downloads in desktop Settings.
      await page.reload();
      const canDownloadSwitch = page.getByRole("switch", { name: "Can start downloads" });
      await expect(canDownloadSwitch).toHaveAttribute("aria-checked", "false");
      await canDownloadSwitch.click();
      await expect(canDownloadSwitch).toHaveAttribute("aria-checked", "true");

      // Phone can now queue a whole-account download and see status.
      await mobile.reload();
      await expect(mobile.getByText("Downloads are off for this phone")).toHaveCount(0);
      // The phone has the desktop's whole Run form: every site, Other URL, and the Advanced options.
      for (const siteLabel of ["X", "Instagram", "Bluesky", "Pixiv", "Reddit", "Other URL"]) {
        await expect(mobile.getByRole("radio", { name: siteLabel, exact: true })).toBeVisible();
      }
      await mobile.getByText("Advanced", { exact: true }).click();
      await expect(mobile.getByLabel("Folder name")).toBeVisible();
      await mobile.getByLabel("Account", { exact: true }).fill("alice_e2e");
      await expect(submitBtn).toBeEnabled();
      await submitBtn.click();
      const aliceRun = mobile.getByRole("link", { name: /^alice_e2e, / }).first();
      await expect(aliceRun).toBeVisible();
      expect(await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      // History lists the PC's runs and opens one; deleting it waits for "Can manage runs and history".
      await mobile.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "History" }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
      const runHref = (await aliceRun.getAttribute("href"))!;
      await aliceRun.click();
      await expect(mobile.getByRole("heading", { level: 1, name: "alice_e2e" })).toBeVisible();
      await expect(mobile.getByRole("button", { name: "Run again" })).toBeEnabled({ timeout: 20_000 });
      await mobile.getByRole("button", { name: "Run options" }).click();
      await expect(mobile.getByRole("menuitem", { name: /Delete from History/ })).toBeDisabled();
      const manageRuns = page.getByRole("switch", { name: "Can manage runs and history" });
      await expect(manageRuns).toHaveAttribute("aria-checked", "false");
      await manageRuns.click();
      await expect(manageRuns).toHaveAttribute("aria-checked", "true");
      await mobile.reload();
      await mobile.getByRole("button", { name: "Run options" }).click();
      await mobile.getByRole("menuitem", { name: /Delete from History/ }).click();
      await mobile.getByRole("alertdialog", { name: "Delete this run?" }).getByRole("button", { name: "Delete" }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
      await expect(mobile.locator(`a[href="${runHref}"]`)).toHaveCount(0);
      await manageRuns.click();
      await expect(manageRuns).toHaveAttribute("aria-checked", "false");

      // A shared Instagram profile offers the whole account and the link itself.
      await mobile.goto(`${GATEWAY}/m/share?url=https%3A%2F%2Fwww.instagram.com%2Fsome.artist%2F`);
      await expect(mobile.getByRole("button", { name: "Download all media from @some.artist" })).toBeEnabled();
      await expect(mobile.getByRole("button", { name: "Download just this link" })).toBeEnabled();

      // Share target extracts X post URL from text parameter (Android X app style).
      await mobile.goto(
        `${GATEWAY}/m/share?title=Artist%20on%20X&text=Check%20this%20https%3A%2F%2Fx.com%2Falice_e2e%2Fstatus%2F1834220145123456789%3Fs%3D20`,
      );
      await expect(mobile.getByRole("heading", { level: 1, name: "Shared link" })).toBeVisible();
      await expect(mobile.getByText("https://x.com/alice_e2e/status/1834220145123456789")).toBeVisible();
      const postBtn = mobile.getByRole("button", { name: "Download this post" });
      const acctBtn = mobile.getByRole("button", { name: "Download all media from @alice_e2e" });
      await expect(postBtn).toBeEnabled();
      await expect(acctBtn).toBeEnabled();
      expect((await postBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect((await acctBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await postBtn.click();
      await expect(mobile.getByText(/post 1834220145123456789/).first()).toBeVisible();
      expect(await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);

      // Turning the flag off revokes write access immediately.
      await canDownloadSwitch.click();
      await expect(canDownloadSwitch).toHaveAttribute("aria-checked", "false");
      expect(
        (
          await phone.request.post(`${GATEWAY}/m/api/downloads`, {
            data: { mode: "account", account: "alice_e2e", kind: "both" },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await phone.request.post(`${GATEWAY}/m/api/downloads`, {
            data: { mode: "account", account: "alice_e2e", kind: "both" },
            headers: { origin: "http://evil.example" },
          })
        ).status(),
      ).toBe(403);
    } finally {
      await phone?.close();
      await cleanUp(page);
    }
  });

  test("phone deletes files, renames an account and changes settings only with its switches", async ({ page, browser }) => {
    // Named like a phone page on purpose: the Library must still open it.
    const folder = "history";
    const mediaRoot = process.env.GATHER_MEDIA_ROOT ?? process.cwd();
    test.skip(mediaRoot === process.cwd(), "needs a temporary GATHER_MEDIA_ROOT: this test deletes and renames folders");
    const dir = join(mediaRoot, folder, "Image");
    await mkdir(dir, { recursive: true });
    await writeFile(join(mediaRoot, folder, "archive.sqlite3"), "");
    for (let index = 0; index < 3; index++) await writeFile(join(dir, photo(index)), PNG_1X1);
    await cleanUp(page);
    await page.goto("/settings");
    let phone: Awaited<ReturnType<typeof browser.newContext>> | undefined;
    try {
      const link = await pairingLink(page);
      phone = await newPhone(browser);
      const mobile = await phone.newPage();
      const errors: Error[] = [];
      mobile.on("pageerror", (error) => errors.push(error));
      await mobile.goto(`${GATEWAY}/m/pair${new URL(link).hash}`);
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

      await mobile.getByRole("link", { name: folder, exact: true }).first().click();
      await expect(mobile).toHaveURL(new RegExp(`/m\\?account=${folder}$`));
      await expect(mobile.getByRole("heading", { level: 1, name: folder })).toBeVisible();
      const tiles = mobile.locator("button[data-index]");
      await expect(tiles).toHaveCount(3);

      // Deleting waits for "Can delete and rename".
      await mobile.getByRole("button", { name: "Select", exact: true }).click();
      await tiles.first().click();
      await expect(mobile.getByRole("button", { name: "Delete" })).toBeDisabled();
      await setPermission(page, "Can delete and rename", true);
      await mobile.reload();
      await expect(tiles).toHaveCount(3);
      await mobile.getByRole("button", { name: "Select", exact: true }).click();
      await tiles.first().click();
      await mobile.getByRole("button", { name: "Delete" }).click();
      await mobile.getByRole("alertdialog", { name: /Delete 1 file/ }).getByRole("button", { name: "Delete" }).click();
      await expect(tiles).toHaveCount(2);
      await expect.poll(async () => (await readdir(dir)).length).toBe(2);

      // Renaming moves the phone to the new folder's address.
      await mobile.getByRole("button", { name: "Filter and sort" }).click();
      await mobile.getByRole("menuitem", { name: "Rename folder" }).click();
      const rename = mobile.getByRole("dialog", { name: /Rename/ });
      await rename.getByRole("textbox").fill("history_renamed");
      await rename.getByRole("button", { name: "Rename" }).click();
      await expect(mobile).toHaveURL(/\/m\/history_renamed$/);
      await expect(mobile.getByRole("heading", { level: 1, name: "history_renamed" })).toBeVisible();
      expect(existsSync(join(mediaRoot, "history_renamed", "Image"))).toBe(true);

      // Settings are read-only until "Can change settings" is on.
      await mobile.goto(`${GATEWAY}/m/settings`);
      await expect(mobile.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
      const retention = mobile.getByRole("textbox", { name: "History retention (runs)" });
      await expect(retention).toBeDisabled();
      await setPermission(page, "Can change settings", true);
      await mobile.reload();
      await expect(retention).toBeEnabled();
      const before = await retention.inputValue();
      await retention.fill("123");
      await retention.blur();
      await expect(mobile.getByText("Saved", { exact: true })).toBeVisible();
      await page.goto("/settings");
      await expect(page.getByRole("spinbutton", { name: /History retention/ })).toHaveValue("123");
      await mobile.getByRole("textbox", { name: "History retention (runs)" }).fill(before);
      await mobile.getByRole("textbox", { name: "History retention (runs)" }).blur();
      await expect(mobile.getByText("Saved", { exact: true })).toBeVisible();
      expect(await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await phone?.close();
      await cleanUp(page);
      await rm(join(mediaRoot, folder), { recursive: true, force: true });
      await rm(join(mediaRoot, "history_renamed"), { recursive: true, force: true });
    }
  });

  test("offline phone gallery: saves copies the PC has made, then browses them while offline", async ({ page, browser }) => {
    test.setTimeout(180_000);
    await cleanUp(page);
    await page.goto("/settings");
    await page.waitForLoadState("networkidle");
    const damaged = join(mediaRoot, ACCOUNT, "Image", "2025", DAMAGED);
    await writeFile(damaged, "not a picture");
    let phone: Awaited<ReturnType<typeof browser.newContext>> | undefined;
    try {
      // Enable offline sync in desktop Settings.
      const offlineToggle = page.getByRole("switch", { name: "Allow offline sync on paired phones" });
      await expect(offlineToggle).toHaveAttribute("aria-checked", "false");
      await offlineToggle.click();
      await expect(offlineToggle).toHaveAttribute("aria-checked", "true");
      const hash = new URL(await pairingLink(page)).hash;

      phone = await newPhone(browser);
      const mobile = await phone.newPage();
      const errors: Error[] = [];
      mobile.on("pageerror", (error) => errors.push(error));

      await mobile.goto(`${GATEWAY}/m/pair${hash}`);
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

      // Wait for service worker to control /m and precache /m/offline.
      await expect
        .poll(() =>
          mobile.evaluate(async () => {
            if (!("serviceWorker" in navigator)) return false;
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller) return false;
            const cache = await caches.open("gather-m-shell-v3");
            return Boolean(await cache.match("/m/offline"));
          }),
        )
        .toBe(true);

      // One favorite, so the offline view has something to list.
      await setPermission(page, "Can change favorites", true);
      await mobile.goto(`${GATEWAY}/m/${ACCOUNT}`);
      const viewer = mobile.getByRole("dialog");
      await mobile.getByRole("button", { name: photo(1) }).click();
      const star = viewer.getByRole("button", { name: "Favorite" });
      await expect(star).toBeEnabled();
      if ((await star.getAttribute("aria-pressed")) !== "true") await pressStar(mobile, viewer);
      await viewer.getByRole("button", { name: "Close", exact: true }).click();

      // Nobody presses a sync button: the phone saves what the PC has made, and keeps collecting the rest as it appears.
      await mobile.goto(`${GATEWAY}/m`);
      await mobile.getByRole("button", { name: "Offline on this phone" }).click();
      const sheet = mobile.getByRole("dialog", { name: "Offline on this phone" });
      const cached = (name: string) => mobile.evaluate(async (cache) => (await (await caches.open(cache)).keys()).length, name);
      await expect.poll(() => cached("gather-m-offline-files-v2"), { timeout: 90_000, intervals: [1_000] }).toBeGreaterThanOrEqual(6);
      await expect.poll(() => cached("gather-m-offline-thumbs-v1")).toBeGreaterThanOrEqual(6);
      await expect(sheet.getByText(/Offline copies:/)).toBeVisible();
      // The damaged picture can't be converted; the phone says so instead of waiting for it.
      await expect(sheet.getByText(/1 can't be converted/)).toBeVisible({ timeout: 60_000 });
      await expect(sheet.getByRole("button", { name: "Pause sync" })).toBeVisible();
      await expect(sheet.getByRole("link", { name: "Open offline view" })).toBeVisible();
      await sheet.getByRole("button", { name: "Done" }).click();
      await expect(sheet).toHaveCount(0);

      // Go offline and reload /m -> service worker redirects to cached /m/offline shell.
      await phone.setOffline(true);
      await mobile.reload();
      await expect(mobile.getByText(/Offline, last synced/)).toBeVisible();
      const tabs = mobile.getByRole("navigation", { name: "Main" });
      await expect(tabs.getByRole("button")).toHaveText(["Library", "Favorites"]);

      // The saved account renders its cached thumbnails.
      await mobile.getByRole("button", { name: ACCOUNT }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: ACCOUNT })).toBeVisible();
      await mobile.getByRole("button", { name: "Filter and sort" }).click();
      await mobile.getByRole("menuitemcheckbox", { name: "Photos" }).click();
      const tiles = mobile.locator("button[data-index]");
      await expect(tiles).toHaveCount(6);
      await expect.poll(() => imageLoaded(tiles.first().locator("img"))).toBe(true);

      // The viewer shows the saved copy and offers nothing that needs the PC.
      await tiles.first().click();
      await expect(viewer.getByText("Saved offline copy")).toBeVisible();
      await expect(viewer.getByTestId("viewer-stage").locator('img[alt]:not([alt=""])')).toBeVisible();
      await expect(viewer.getByRole("button", { name: "Download" })).toBeDisabled();
      await expect(viewer.getByRole("button", { name: "Favorite" })).toBeDisabled();
      await mobile.goBack();
      await expect(viewer).toHaveCount(0);
      // Back again returns to the saved library, still on this page.
      await mobile.goBack();
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

      await tabs.getByRole("button", { name: "Favorites" }).click();
      await expect(mobile.getByRole("heading", { level: 1, name: "Favorites" })).toBeVisible();
      await expect(mobile.getByRole("button", { name: photo(1) })).toBeVisible();

      // Come back online and return to the live library.
      await phone.setOffline(false);
      await mobile.getByRole("button", { name: /Try again|Live library/ }).click();
      await expect(mobile.getByRole("button", { name: "Offline on this phone" })).toBeVisible();

      // Revoking the phone on the PC makes the next look at the PC (401) wipe both thumbnail and file caches.
      await page.reload();
      await page.getByRole("button", { name: "Remove", exact: true }).first().click();
      await expect(page.getByText("No phone is paired.")).toBeVisible();
      await mobile.getByRole("button", { name: "Offline on this phone" }).click();
      const checkNow = sheet.getByRole("button", { name: "Check now" });
      if (await checkNow.isVisible()) await checkNow.click();
      await expect(sheet.getByText(/Offline data was cleared/)).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(async () => (await cached("gather-m-offline-thumbs-v1")) + (await cached("gather-m-offline-files-v2")))
        .toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await rm(damaged, { force: true });
      await phone?.close();
      await cleanUp(page);
    }
  });
});

test("the desktop pages do not show the phone UI", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: "Run" })).toBeVisible();
});
