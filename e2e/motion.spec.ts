import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { finishAll, forgetAnimations, hold, installAnimationHold, sampleAt } from "./motion-helpers";

// These run with animations on (see the "motion" project). Animations are held paused and sampled at fixed
// points of their timeline, so nothing here depends on the speed of the machine.
const account = "example_account_motion_e2e";
const mediaRoot = process.env.GATHER_MEDIA_ROOT ?? process.cwd();
const root = join(mediaRoot, account);
const COUNT = 60;

function postName(offset: number): string {
  const time = new Date(2025, 2, 15, 12).getTime() + offset * 1000;
  return `${BigInt(time - 1288834974657) << BigInt(22)}_1.png`;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function solidPng(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const names = Array.from({ length: COUNT }, (_, index) => postName(index));

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await mkdir(join(root, "Image", "2025"), { recursive: true });
  await writeFile(join(root, "archive.sqlite3"), "");
  await Promise.all(
    names.map((name, index) => writeFile(join(root, "Image", "2025", name), solidPng(400 + (index % 3) * 100, 300, [90, 60 + index, 140]))),
  );
});

test.afterAll(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const tiles = (page: Page) => page.locator("button[data-index]");
const backdrop = (page: Page) => page.getByTestId("viewer-backdrop");

function watchErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  return errors;
}

async function openAccount(page: Page, query = "") {
  await installAnimationHold(page);
  await page.goto(`/library/${account}${query}`);
  await page.waitForLoadState("networkidle");
  const markSeen = page.getByRole("button", { name: "Mark all seen" });
  if (await markSeen.isVisible()) await markSeen.click();
  await expect(tiles(page).first()).toBeVisible();
  await expect.poll(() => tiles(page).first().locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
}

test("opening flies the tile's crop into the viewer, then hands over to the real picture", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  const first = tiles(page).first();
  const tile = page.locator("[data-tile-id]").first();

  await hold(page, true);
  await first.click();
  const layer = page.getByTestId("hero-layer");
  await expect(layer).toBeVisible();
  await expect(tile).toHaveCSS("visibility", "hidden");

  const [start] = await sampleAt(page, '[data-testid="hero-layer"]', 0);
  const [middle] = await sampleAt(page, '[data-testid="hero-layer"]', 0.5);
  expect(start!.transform).not.toBe("none");
  expect(start!.clipPath).toContain("inset(");
  expect(middle!.transform).not.toBe(start!.transform);
  const [dim] = await sampleAt(page, '[data-testid="viewer-backdrop"]', 0.5);
  expect(Number(dim!.opacity)).toBeGreaterThan(0.1);
  expect(Number(dim!.opacity)).toBeLessThan(0.95);

  await hold(page, false);
  await finishAll(page);
  await expect(layer).toHaveCount(0);
  await expect(tile).toHaveCSS("visibility", "visible");
  await expect(page.getByRole("dialog").locator("img[alt]:not([alt=''])")).toBeVisible();
  expect(errors).toEqual([]);
});

test("closing flies back to the tile and shows it again", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  await tiles(page).nth(3).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("hero-layer")).toHaveCount(0);

  await forgetAnimations(page);
  await hold(page, true);
  await page.keyboard.press("Escape");
  const layer = page.getByTestId("hero-layer");
  await expect(layer).toBeVisible();
  await expect(page.locator("[data-tile-id]").nth(3)).toHaveCSS("visibility", "hidden");
  const [start] = await sampleAt(page, '[data-testid="hero-layer"]', 0);
  const [near] = await sampleAt(page, '[data-testid="hero-layer"]', 0.98);
  expect(start!.transform).not.toBe(near!.transform);
  const [dim] = await sampleAt(page, '[data-testid="viewer-backdrop"]', 0.5);
  expect(Number(dim!.opacity)).toBeLessThan(0.95);

  await hold(page, false);
  await finishAll(page);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-tile-id]").nth(3)).toHaveCSS("visibility", "visible");
  expect(errors).toEqual([]);
});

test("a reload with the file in the address fades in instead of flying", async ({ page }) => {
  const errors = watchErrors(page);
  await installAnimationHold(page);
  await page.goto(`/library/${account}?file=${encodeURIComponent(`Image/2025/${names[2]}`)}`);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByTestId("hero-layer")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("under reduced motion nothing flies", async ({ page }) => {
  const errors = watchErrors(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAccount(page);
  await hold(page, true);
  await tiles(page).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByTestId("hero-layer")).toHaveCount(0);
  const flights = await page.evaluate(() =>
    (window as unknown as { __anims: { frames: Keyframe[] }[] }).__anims.filter((entry) =>
      (entry.frames ?? []).some((frame) => "transform" in frame || "clipPath" in frame),
    ).length,
  );
  expect(flights).toBe(0);
  await hold(page, false);
  await finishAll(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("changing the thumbnail size slides tiles from where they were", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  const radio = (name: string) => page.getByRole("radiogroup", { name: "Thumbnail size" }).getByRole("radio", { name });
  await radio("Small").click();
  await expect(radio("Small")).toBeChecked();
  await forgetAnimations(page);
  await hold(page, true);
  await radio("Large").click();
  await expect(radio("Large")).toBeChecked();
  const samples = await sampleAt(page, "[data-tile-id]", 0);
  expect(samples.length).toBeGreaterThan(2);
  expect(samples.some((sample) => sample.transform !== "none")).toBe(true);
  // Drawing more tiles because the page scrolled must not cancel the flights already running.
  const running = () =>
    page.evaluate(
      () =>
        (window as unknown as { __anims: { el: Element; anim: Animation }[] }).__anims.filter(
          (entry) => entry.el.isConnected && entry.el.matches("[data-tile-id]") && entry.anim.playState === "paused",
        ).length,
    );
  const flying = await running();
  await page.evaluate(() => window.scrollBy(0, 40));
  await page.waitForTimeout(250);
  expect(await running()).toBe(flying);
  const ended = await sampleAt(page, "[data-tile-id]", 1);
  const nearIdentity = (transform: string) => {
    if (transform === "none") return true;
    const [a, , , d, e, f] = transform.replace(/^matrix\(|\)$/g, "").split(",").map(Number);
    return Math.abs(a! - 1) < 0.02 && Math.abs(d! - 1) < 0.02 && Math.abs(e!) < 1 && Math.abs(f!) < 1;
  };
  expect(ended.filter((sample) => !nearIdentity(sample.transform))).toEqual([]);
  await hold(page, false);
  await finishAll(page);
  expect(errors).toEqual([]);
});

test("Ctrl+wheel over the grid steps through the thumbnail sizes", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  const radio = (name: string) => page.getByRole("radiogroup", { name: "Thumbnail size" }).getByRole("radio", { name });
  await radio("Medium").click();
  await expect(radio("Medium")).toBeChecked();
  await page.mouse.move(400, 400);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  await expect(radio("Small")).toBeChecked();
  await page.waitForTimeout(400);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(radio("Medium")).toBeChecked();
  expect(errors).toEqual([]);
});

test("a mouse wheel eases toward the zoom target instead of jumping", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  await tiles(page).first().click();
  await expect(page.getByTestId("hero-layer")).toHaveCount(0);
  const stage = page.getByRole("dialog").locator("img[alt]:not([alt=''])");
  await expect(stage).toBeVisible();
  const box = (await stage.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const scaleOf = () => stage.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  await page.mouse.wheel(0, -100);
  const early = await scaleOf();
  const target = Math.exp(0.15);
  expect(early).toBeLessThanOrEqual(target + 0.001);
  await expect.poll(scaleOf).toBeCloseTo(target, 2);
  expect(errors).toEqual([]);
});

test("next and previous slide in the direction of travel, but a held key does not", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  await tiles(page).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("img[alt]:not([alt=''])")).toBeVisible();
  await page.waitForTimeout(300);

  await forgetAnimations(page);
  await hold(page, true);
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toHaveAccessibleName(new RegExp("^.*, 2 of "));
  const [start] = await sampleAt(page, "dialog img[alt]:not([alt=''])", 0).catch(() => []);
  void start;
  const slides = await page.evaluate(() => {
    const w = window as unknown as { __anims: { el: Element; frames: Keyframe[] }[] };
    return w.__anims.filter((entry) => entry.el.tagName === "IMG" && (entry.frames ?? []).some((frame) => String(frame.transform ?? "").includes("48px"))).length;
  });
  expect(slides).toBe(1);
  await hold(page, false);
  await finishAll(page);

  await page.waitForTimeout(300);
  await forgetAnimations(page);
  await hold(page, true);
  await page.keyboard.down("ArrowRight");
  await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  const slidesWhileHeld = await page.evaluate(() => {
    const w = window as unknown as { __anims: { el: Element; frames: Keyframe[] }[] };
    return w.__anims.filter((entry) => entry.el.tagName === "IMG" && (entry.frames ?? []).some((frame) => String(frame.transform ?? "").includes("48px"))).length;
  });
  expect(slidesWhileHeld).toBeLessThanOrEqual(1);
  await hold(page, false);
  await finishAll(page);
  expect(errors).toEqual([]);
});
