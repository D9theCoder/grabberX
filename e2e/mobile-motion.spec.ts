import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Browser, CDPSession, Locator, Page } from "@playwright/test";
import { finishAll, forgetAnimations, hold, installAnimationHold, sampleAt } from "./motion-helpers";

/**
 * The phone gallery's motion, with animations on: the tile-to-viewer flight, drag to dismiss, the swipe that can be
 * caught mid-flight, the live pinch on the grid and the sheets. It pairs a phone the way mobile.spec.ts does and runs
 * through `npm run test:e2e:mobile` (a production build on spare ports, with its own state and media folders).
 */
const MOBILE_PORT = process.env.GATHER_MOBILE_PORT ?? "3411";
const ACCOUNT = "example_mobile_motion_e2e";
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const photo = (index: number) => `180000000000000010${index}_1.png`;

type Point = { x: number; y: number };

const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: Point[]) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id: id + 1 })) });

async function drag(cdp: CDPSession, from: Point, to: Point, steps = 8) {
  await touch(cdp, "touchStart", [from]);
  for (let step = 1; step <= steps; step++) {
    await touch(cdp, "touchMove", [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }]);
  }
}

const sharingSwitch = (page: Page) => page.getByRole("switch", { name: "Share the gallery on my network" });

async function cleanUp(page: Page) {
  await page.goto("/settings");
  const toggle = sharingSwitch(page);
  if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const remove = page.getByRole("button", { name: "Remove", exact: true });
  while ((await remove.count()) > 0) {
    await remove.first().click();
    await page.waitForTimeout(300);
  }
}

async function pairingLink(page: Page): Promise<string> {
  const toggle = sharingSwitch(page);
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

const newPhone = (browser: Browser) =>
  browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true });

const sampleBox = (locator: Locator) =>
  locator.evaluate((el) => ({
    transform: getComputedStyle(el).transform,
    scale: new DOMMatrixReadOnly(getComputedStyle(el).transform).a,
    opacity: getComputedStyle(el).opacity,
  }));

test.use({ actionTimeout: 10_000 });

test.describe("mobile gallery motion", () => {
  test.describe.configure({ mode: "serial" });
  const mediaRoot = process.env.GATHER_MEDIA_ROOT ?? process.cwd();

  test.beforeAll(async () => {
    const dir = join(mediaRoot, ACCOUNT, "Image", "2025");
    await mkdir(dir, { recursive: true });
    await writeFile(join(mediaRoot, ACCOUNT, "archive.sqlite3"), "");
    for (let index = 0; index < 12; index++) await writeFile(join(dir, photo(index)), PNG_1X1);
  });

  test.afterAll(async () => {
    await rm(join(mediaRoot, ACCOUNT), { recursive: true, force: true });
  });

  test("tile flight, drag to dismiss, a catchable swipe, the live pinch and the sheets", async ({ page, browser }) => {
    test.setTimeout(180_000);
    await cleanUp(page);
    await page.goto("/settings");
    await page.waitForLoadState("networkidle");
    try {
      const link = await pairingLink(page);
      await page.getByRole("radiogroup", { name: "Connection mode" }).getByRole("radio", { name: "HTTPS (installable PWA)" }).click();
      const hash = new URL(link).hash;

      const phone = await newPhone(browser);
      const mobile = await phone.newPage();
      const errors: Error[] = [];
      mobile.on("pageerror", (error) => errors.push(error));
      await installAnimationHold(mobile);
      await mobile.addInitScript(() => {
        const ticks: number[] = [];
        (window as unknown as { __ticks: number[] }).__ticks = ticks;
        navigator.vibrate = (pattern) => {
          ticks.push(Array.isArray(pattern) ? (pattern[0] ?? 0) : pattern);
          return true;
        };
      });

      await mobile.goto(`https://127.0.0.1:${MOBILE_PORT}/m/pair${hash}`);
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

      // Opening an album card grows its cover from the card to the whole screen, then crossfades into the album.
      await forgetAnimations(mobile);
      await hold(mobile, true);
      const card = mobile.getByRole("link", { name: ACCOUNT });
      const cardBox = (await card.locator("[data-album-cover]").boundingBox())!;
      await card.click();
      await expect(mobile.getByRole("heading", { level: 1, name: ACCOUNT })).toBeAttached();
      const flight = mobile.getByTestId("album-flight");
      const [albumStart] = await sampleAt(mobile, '[data-testid="album-enter"]', 0);
      expect(Number(albumStart!.opacity)).toBeLessThan(0.2);
      await sampleAt(mobile, '[data-testid="album-flight"]', 0);
      const coverStart = (await flight.boundingBox())!;
      expect(await flight.locator("img").first().evaluate((img: HTMLImageElement) => img.naturalWidth > 0 && getComputedStyle(img).opacity === "1")).toBe(true);
      expect(coverStart.x).toBeCloseTo(cardBox.x, 0);
      expect(coverStart.width).toBeCloseTo(cardBox.width, 0);
      await sampleAt(mobile, '[data-testid="album-flight"]', 0.99);
      const coverEnd = (await flight.boundingBox())!;
      expect(coverEnd.width).toBeGreaterThanOrEqual(400);
      expect(coverEnd.height).toBeGreaterThanOrEqual(900);
      await hold(mobile, false);
      await finishAll(mobile);
      await expect(flight).toHaveCount(0);

      // Back in the Library the cover shrinks into its card, showing its picture, and the card comes back after.
      await forgetAnimations(mobile);
      await hold(mobile, true);
      await mobile.getByRole("link", { name: "Library" }).first().click();
      await expect(mobile.getByRole("heading", { level: 1, name: "Library" })).toBeAttached();
      await sampleAt(mobile, '[data-testid="album-flight"]', 0.5);
      await expect(flight).toHaveCount(1);
      expect(await flight.locator("img").first().evaluate((img: HTMLImageElement) => img.naturalWidth > 0 && getComputedStyle(img).opacity === "1")).toBe(true);
      await expect(card.locator("[data-album-cover]")).toHaveCSS("visibility", "hidden");
      await hold(mobile, false);
      await finishAll(mobile);
      await expect(flight).toHaveCount(0);
      await expect(card.locator("[data-album-cover]")).toHaveCSS("visibility", "visible");
      await card.click();
      await expect(mobile.getByRole("heading", { level: 1, name: ACCOUNT })).toBeVisible();
      const tiles = mobile.locator("button[data-index]");
      await expect(tiles).toHaveCount(12);
      await expect.poll(() => tiles.first().locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
      const cdp = await phone.newCDPSession(mobile);
      const viewer = mobile.getByRole("dialog");
      const stage = viewer.getByTestId("viewer-stage");
      const backdrop = viewer.getByTestId("viewer-backdrop");
      const layer = mobile.getByTestId("hero-layer");
      const tileBox = mobile.locator("[data-tile-id]");

      // Opening: the tile's crop flies into the viewer and the tile is hidden until it lands.
      await hold(mobile, true);
      await tiles.nth(1).click();
      await expect(layer).toBeVisible();
      await expect(tileBox.nth(1)).toHaveCSS("visibility", "hidden");
      const [flightStart] = await sampleAt(mobile, '[data-testid="hero-layer"]', 0);
      const [flightMiddle] = await sampleAt(mobile, '[data-testid="hero-layer"]', 0.5);
      expect(flightStart!.clipPath).toContain("inset(");
      expect(flightMiddle!.transform).not.toBe(flightStart!.transform);
      const [dimmed] = await sampleAt(mobile, '[data-testid="viewer-backdrop"]', 0.5);
      expect(Number(dimmed!.opacity)).toBeLessThan(0.95);
      await hold(mobile, false);
      await finishAll(mobile);
      await expect(layer).toHaveCount(0);
      await expect(tileBox.nth(1)).toHaveCSS("visibility", "visible");

      // Dragging down: the photo shrinks and the backdrop fades with the finger; letting go early springs back.
      const group = stage.locator("> div > div").first();
      await drag(cdp, { x: 206, y: 420 }, { x: 206, y: 540 });
      const mid = await sampleBox(group);
      expect(mid.scale).toBeLessThan(1);
      expect(mid.scale).toBeGreaterThan(0.79);
      expect(Number((await sampleBox(backdrop)).opacity)).toBeLessThan(0.98);
      await touch(cdp, "touchMove", [{ x: 206, y: 421 }]);
      await touch(cdp, "touchEnd", []);
      await expect(viewer).toBeVisible();
      await finishAll(mobile);
      await expect.poll(async () => Number((await sampleBox(backdrop)).opacity)).toBe(1);

      // Dragging far enough hands the drag pose to the closing flight, which lands on the tile.
      await drag(cdp, { x: 206, y: 300 }, { x: 206, y: 620 });
      await hold(mobile, true);
      await forgetAnimations(mobile);
      await touch(cdp, "touchEnd", []);
      await expect(layer).toBeVisible();
      const [closeStart] = await sampleAt(mobile, '[data-testid="hero-layer"]', 0);
      expect(Number(closeStart!.transform.replace(/^matrix\(/, "").split(",")[0])).toBeLessThan(1);
      await hold(mobile, false);
      await finishAll(mobile);
      await expect(viewer).toHaveCount(0);
      await expect(tileBox.nth(1)).toHaveCSS("visibility", "visible");

      // A swipe can be caught while it settles, and a rapid second swipe advances straight to the next photo instead of rubberbanding.
      await tiles.first().click();
      await expect(viewer).toBeVisible();
      await expect(layer).toHaveCount(0, { timeout: 15_000 });
      await expect(viewer).toHaveAttribute("aria-label", /, 1 of 12$/);
      await forgetAnimations(mobile);
      await hold(mobile, true);
      await drag(cdp, { x: 330, y: 450 }, { x: 80, y: 450 });
      await touch(cdp, "touchEnd", []);
      const [settleHalf] = await sampleAt(mobile, "div", 0.5).then((samples) => samples.filter((sample) => sample.transform.startsWith("matrix") && sample.transform.includes("-")));
      expect(settleHalf).toBeDefined();
      // Immediately swipe again while the first settle is still held halfway — must land on photo 3, not rubberband back.
      await hold(mobile, false);
      await drag(cdp, { x: 340, y: 450 }, { x: 100, y: 450 }, 3);
      await touch(cdp, "touchEnd", []);
      await finishAll(mobile);
      await expect(viewer).toHaveAttribute("aria-label", /, 3 of 12$/);

      // A fast short flick (few steps) also advances instead of snapping back.
      await drag(cdp, { x: 300, y: 450 }, { x: 220, y: 450 }, 2);
      await touch(cdp, "touchEnd", []);
      await finishAll(mobile);
      await expect(viewer).toHaveAttribute("aria-label", /, 4 of 12$/);

      await mobile.keyboard.press("Escape");
      await expect(viewer).toHaveCount(0);

      // The live pinch: the grid scales with the fingers and the column count steps on release, with a tick.
      const root = mobile.getByRole("group", { name: /12 items/ });
      const widthOf = async () => (await tiles.first().boundingBox())!.width;
      const before = await widthOf();
      await touch(cdp, "touchStart", [
        { x: 190, y: 400 },
        { x: 250, y: 400 },
      ]);
      await touch(cdp, "touchMove", [
        { x: 184, y: 400 },
        { x: 256, y: 400 },
      ]);
      expect((await sampleBox(root)).scale).toBeGreaterThan(1.1);
      expect((await sampleBox(root)).scale).toBeLessThan(1.3);
      await touch(cdp, "touchMove", [
        { x: 170, y: 400 },
        { x: 270, y: 400 },
      ]);
      await touch(cdp, "touchEnd", []);
      await expect(viewer).toHaveCount(0);
      await expect.poll(widthOf).toBeGreaterThan(before * 1.3);
      expect(await mobile.evaluate(() => (window as unknown as { __ticks: number[] }).__ticks.length)).toBeGreaterThan(0);
      await finishAll(mobile);

      // Sheets: the menu rises as a sheet and a drag down on its handle dismisses it.
      await mobile.getByRole("button", { name: "Filter and sort" }).click();
      const menu = mobile.getByRole("menu");
      await expect(menu).toBeVisible();
      await mobile.waitForTimeout(800);
      const handle = menu.locator("div.touch-none").first();
      const grip = (await handle.boundingBox())!;
      await drag(cdp, { x: grip.x + grip.width / 2, y: grip.y + 6 }, { x: grip.x + grip.width / 2, y: grip.y + 260 });
      await touch(cdp, "touchEnd", []);
      await expect(menu).toHaveCount(0);

      // Select mode swaps the tab bar for the selection bar by sliding.
      const tabs = mobile.getByRole("navigation", { name: "Main" });
      await mobile.getByRole("button", { name: "Select", exact: true }).click();
      await expect(mobile.getByRole("toolbar", { name: "Selection" })).toBeVisible();
      await expect(tabs).toHaveCount(0);
      await mobile.getByRole("button", { name: "Cancel" }).click();
      await expect(tabs).toBeVisible();

      expect(errors).toEqual([]);
      await phone.close();
    } finally {
      await cleanUp(page);
    }
  });
});
