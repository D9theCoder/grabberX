import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

// Generated files only. The account lives in the app's default media root (the repo folder when run from source).
const account = "example_account_gallery_e2e";
const mediaRoot = process.env.GATHER_MEDIA_ROOT ?? process.cwd();
const root = join(mediaRoot, account);
const MARCH_COUNT = 120;

/** An X file name whose post id carries the date, so month headings don't depend on file times. */
function postName(year: number, month: number, offset = 0, part = 1, extension = "png"): string {
  const time = new Date(year, month - 1, 15, 12).getTime() + offset * 1000;
  return `${BigInt(time - 1288834974657) << BigInt(22)}_${part}.${extension}`;
}

const march = Array.from({ length: MARCH_COUNT }, (_, index) => postName(2025, 3, index));
const stack = [postName(2026, 4, 0, 1), postName(2026, 4, 0, 2)];
const single = postName(2026, 4, 60);
const video = postName(2026, 5, 0, 1, "mp4");
const FILES = MARCH_COUNT + stack.length + 2;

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
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const picture = (index: number) =>
  solidPng(120 + (index % 7) * 40, 120 + (index % 5) * 40, [90, 90 + (index % 100), 140]);

// The tests share one fixture and its saved marks, and the last ones delete from it.
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await mkdir(join(root, "Image", "2025"), { recursive: true });
  await mkdir(join(root, "Image", "2026"), { recursive: true });
  await mkdir(join(root, "Video"), { recursive: true });
  await writeFile(join(root, "archive.sqlite3"), "");
  await Promise.all(march.map((name, index) => writeFile(join(root, "Image", "2025", name), picture(index))));
  await Promise.all([...stack, single].map((name, index) => writeFile(join(root, "Image", "2026", name), picture(index))));
  await writeFile(join(root, "Video", video), Buffer.alloc(2048, 7));
});

test.afterAll(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const tiles = (page: Page) => page.locator("button[data-index]");
// A menu item's accessible name ends with its shortcut, where it has one.
const item = (menu: Locator, name: string) => menu.getByRole("menuitem", { name: new RegExp(`^${name}( (Enter|Space|Del))?$`) });
const tile = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const choose = (page: Page, group: string, option: string) =>
  page.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option }).click();

/** Runs `act` and waits for the Server Action it sends, so a following navigation cannot cut it off. */
async function saved(page: Page, act: () => Promise<unknown>) {
  const response = page.waitForResponse(
    (candidate) => candidate.request().method() === "POST" && Boolean(candidate.request().headers()["next-action"]),
  );
  await act();
  await (await response).finished();
}

/**
 * The app menu closes when the page scrolls. A plain right click scrolls a tile into view and presses within the
 * same frame, so that scroll's event would arrive after the menu opened: scroll first and let two frames pass.
 */
async function rightClick(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await target.page().evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await target.click({ button: "right" });
}

/** Opens the account with nothing marked new, so the sections are the months alone. */
async function openAccount(page: Page) {
  await page.goto(`/library/${account}`);
  await page.waitForLoadState("networkidle");
  const markSeen = page.getByRole("button", { name: "Mark all seen" });
  if (await markSeen.isVisible()) {
    await saved(page, () => markSeen.click());
    await expect(markSeen).toHaveCount(0);
  }
  await expect(tiles(page).first()).toBeVisible();
}

function watchErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  return errors;
}

test("one flat stream across every folder, in months, with stacks and a month rail", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);

  await expect(page.getByRole("heading", { level: 1, name: account })).toBeVisible();
  await expect(page.getByRole("link", { name: "Image", exact: true })).toHaveCount(0);
  await expect(page.getByText(`${FILES} files`, { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: `${FILES} files` })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "May 2026" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "April 2026" })).toBeVisible();

  await expect(tiles(page).first()).toHaveAttribute("aria-label", video);
  await expect(page.getByRole("region", { name: "April 2026" }).locator("button[data-index]")).toHaveCount(2);
  await expect(page.getByTitle("2 files", { exact: true })).toHaveText("2");
  expect(await tiles(page).count()).toBeLessThan(MARCH_COUNT);
  const image = tile(page, single).locator("img");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

  const rail = page.getByRole("navigation", { name: "Jump to month" });
  await rail.getByRole("button", { name: "March 2025" }).click();
  await expect(rail.getByRole("button", { name: "March 2025" })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { level: 2, name: "March 2025" })).toBeInViewport();
  expect(errors).toEqual([]);
});

test("filters, sorts and remembers the thumbnail size", async ({ page }) => {
  await openAccount(page);

  await choose(page, "Show", "Videos");
  await expect(tiles(page)).toHaveCount(1);
  await choose(page, "Show", "Photos");
  await expect(tile(page, video)).toHaveCount(0);
  await expect(page.getByRole("group", { name: `${FILES - 1} files` })).toBeVisible();
  await choose(page, "Show", "Favorites");
  await expect(page.getByText("Nothing matches this filter. Choose All to see every file.")).toBeVisible();

  await choose(page, "Show", "All");
  await choose(page, "Sort by", "Oldest");
  await expect(page.locator("button[data-index='0']")).toHaveAttribute("aria-label", march[0]!);

  await choose(page, "Thumbnail size", "Large");
  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Thumbnail size" }).getByRole("radio", { name: "Large" })).toBeChecked();
});

test("one tile takes Tab, arrows move and Enter opens the viewer", async ({ page }) => {
  await openAccount(page);
  await expect(page.locator("button[data-index][tabindex='0']")).toHaveCount(1);
  await tiles(page).first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("button[data-index='1']")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("button[data-index]:focus")).not.toHaveAttribute("data-index", "1");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("button[data-index]:focus")).toHaveCount(1);
});

test("the viewer walks a post's files, keeps its place on reload and has a filmstrip", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  await tile(page, stack[0]!).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`3 of ${FILES}`);
  await expect(dialog).toContainText("1 of 2 in this post");
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toContainText("2 of 2 in this post");
  expect(new URL(page.url()).searchParams.get("file")).toBe(`Image/2026/${stack[1]}`);

  await page.reload();
  await expect(dialog).toContainText(`4 of ${FILES}`);

  await dialog.getByRole("group", { name: "Nearby files" }).getByRole("button", { name: `File 1: ${video}` }).click();
  await expect(dialog).toContainText(`1 of ${FILES}`);
  await expect(dialog.getByRole("group", { name: "Video controls" })).toBeVisible();
  await expect(dialog.getByRole("slider", { name: "Seek" })).toBeDisabled();
  // The arrows stay at one height whether a video's control bar is showing or not.
  const nextArrowY = async () => (await dialog.getByRole("button", { name: "Next" }).boundingBox())!.y;
  const videoArrowY = await nextArrowY();

  await page.keyboard.press("ArrowRight");
  await expect(dialog).toContainText(`2 of ${FILES}`);
  await expect(dialog.getByRole("group", { name: "Video controls" })).toHaveCount(0);
  expect(await nextArrowY()).toBeCloseTo(videoArrowY, 0);
  await page.keyboard.press("i");
  await expect(dialog.getByRole("complementary", { name: "Details" })).toContainText(account);
  const pictureScale = () =>
    dialog.locator("[style*='touch-action'] img").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  await page.keyboard.press("+");
  await expect.poll(pictureScale).toBeGreaterThan(1.4);
  // The zoom has no readout or reset button over the picture; the keyboard, double-click and zooming out all reset it.
  await expect(dialog.getByRole("button", { name: "Reset zoom" })).toHaveCount(0);
  await expect(dialog).not.toContainText(/\d×/);
  await page.keyboard.press("0");
  await expect.poll(pictureScale).toBeCloseTo(1, 2);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(tile(page, single)).toBeFocused();
  expect(page.url()).not.toContain("file=");
  expect(errors).toEqual([]);
});

test("favorites from the tile and the viewer, and the favorites view", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);

  const wrapper = tile(page, single).locator("..");
  await wrapper.hover();
  await saved(page, () => wrapper.getByRole("button", { name: "Add to favorites" }).click());
  await expect(wrapper.getByRole("button", { name: "Remove from favorites" })).toHaveAttribute("aria-pressed", "true");

  await choose(page, "Show", "Favorites");
  await expect(tiles(page)).toHaveCount(1);

  // Inside the viewer the star can come off and go back on without the file leaving.
  await tiles(page).first().click();
  const dialog = page.getByRole("dialog");
  await saved(page, () => page.keyboard.press("l"));
  await expect(dialog.getByRole("button", { name: "Add to favorites (L)" })).toBeVisible();
  await saved(page, () => page.keyboard.press("l"));
  await expect(dialog.getByRole("button", { name: "Remove from favorites (L)" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/library?view=favorites");
  const section = page.getByRole("region", { name: account });
  await expect(section.locator("button[data-index]")).toHaveCount(1);
  await expect(section.getByRole("link", { name: account })).toHaveAttribute("href", `/library/${account}`);
  await saved(page, () => section.getByRole("button", { name: "Remove from favorites" }).click());
  await expect(section).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("files added since the last visit come first until marked seen", async ({ page }) => {
  await openAccount(page);
  const added = postName(2026, 6, Date.now() % 100_000);
  const path = join(root, "Image", added);
  await writeFile(path, picture(3));
  try {
    await page.reload();
    const fresh = page.getByRole("region", { name: "New since your last visit" });
    await expect(fresh.locator("button[data-index]")).toHaveCount(1);
    await expect(fresh.locator("button[data-index]")).toHaveAttribute("aria-label", added);
    await expect(page.getByRole("heading", { level: 2, name: "June 2026" })).toHaveCount(0);

    await saved(page, () => page.getByRole("button", { name: "Mark all seen" }).click());
    await expect(fresh).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: "June 2026" })).toBeVisible();
  } finally {
    await rm(path, { force: true });
  }
});

test("select mode counts files, drags, and offers the menus and one zip", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);

  await rightClick(tile(page, single));
  const menu = page.getByRole("menu");
  for (const name of ["Open", "Add to favorites", "Download", "Copy image", "Copy path", "Select", "Delete"]) {
    await expect(item(menu, name)).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await rightClick(tile(page, stack[0]!));
  await expect(menu.getByRole("menuitem", { name: "Download 2 files" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Delete 2 files" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toContainText("Nothing selected");
  await tile(page, stack[0]!).click();
  await expect(bar).toContainText("2 files selected");
  await rightClick(tile(page, stack[0]!));
  await expect(menu.getByRole("menuitem", { name: "Add 2 to favorites" })).toBeVisible();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "Clear" }).click();

  await choose(page, "Sort by", "Oldest");
  const first = page.locator("button[data-index='0']");
  const start = await first.boundingBox();
  const end = await page.locator("button[data-index='3']").boundingBox();
  expect(start && end).toBeTruthy();
  await page.mouse.move(start!.x + 10, start!.y + 10);
  await page.mouse.down();
  await page.mouse.move(start!.x + 40, start!.y + 30, { steps: 4 });
  await page.mouse.move(end!.x + end!.width - 5, end!.y + 10, { steps: 8 });
  await page.mouse.up();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("button[data-index='3']")).toHaveAttribute("aria-pressed", "true");

  // A click after the drag toggles one tile off, and the next one puts it back.
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");

  const download = page.waitForEvent("download");
  await bar.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);

  await bar.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(/Delete \d+ files\?/);
  await expect(confirm).toContainText("still remembers them in the archive");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await first.focus();
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a held or dragged mouse starts selecting, Shift+click ranges and a quick click still opens", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  await choose(page, "Sort by", "Oldest");
  const nth = (index: number) => page.locator(`button[data-index='${index}']`);
  await expect(nth(0)).toHaveAttribute("aria-label", march[0]!);
  const bar = page.getByRole("toolbar", { name: "Selection" });
  const dialog = page.getByRole("dialog");

  await nth(1).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(bar).toHaveCount(0);

  await nth(0).hover();
  await page.mouse.down();
  await page.waitForTimeout(650);
  await page.mouse.up();
  await expect(bar).toContainText("1 file selected");
  await expect(nth(0)).toHaveAttribute("aria-pressed", "true");
  await expect(dialog).toHaveCount(0);

  await nth(2).click({ modifiers: ["Shift"] });
  await expect(bar).toContainText("3 files selected");
  await bar.getByRole("button", { name: "Done" }).click();
  await expect(bar).toHaveCount(0);

  await page.evaluate(() => window.scrollTo(0, 0));
  const boxes = await Promise.all([0, 1, 2, 3].map(async (index) => (await nth(index).boundingBox())!));
  const from = { x: boxes[0]!.x + 10, y: boxes[0]!.y + 10 };
  const to = { x: boxes[2]!.x + 5, y: boxes[2]!.y + 10 };
  // Which tiles the rectangle touches depends on how the rows break, so read it from the layout on screen.
  const touched = boxes.map(
    (box) =>
      box.x < Math.max(from.x, to.x) &&
      box.x + box.width > Math.min(from.x, to.x) &&
      box.y < Math.max(from.y, to.y) + 1 &&
      box.y + box.height > Math.min(from.y, to.y),
  );
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(bar).toContainText(`${touched.filter(Boolean).length} files selected`);
  for (const [index, hit] of touched.entries()) await expect(nth(index)).toHaveAttribute("aria-pressed", String(hit));
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a zip keeps folders only for files that share a name, and one file downloads as itself", async ({ request, baseURL }) => {
  const shared = "same-name.png";
  const paths = [join(root, "Image", "2025", shared), join(root, "Image", "2026", shared)];
  await Promise.all(paths.map((path) => writeFile(path, picture(1))));
  try {
    const body = new URLSearchParams({ account, path: "" });
    for (const name of [`Image/2025/${shared}`, `Image/2026/${shared}`, `Image/2026/${single}`]) body.append("name", name);
    const response = await request.post("/api/media/zip", {
      headers: { origin: new URL(baseURL!).origin, "content-type": "application/x-www-form-urlencoded" },
      data: body.toString(),
    });
    expect(response.status()).toBe(200);
    const zip = (await response.body()).toString("latin1");
    expect(zip).toContain(`Image/2025/${shared}`);
    expect(zip).toContain(`Image/2026/${shared}`);
    expect(zip).toContain(single);
    expect(zip).not.toContain(`Image/2026/${single}`);

    const one = await request.get(`/api/media?account=${account}&path=Image/2026/${single}&download=1`);
    expect(one.headers()["content-disposition"]).toBe(`attachment; filename="${single}"`);
  } finally {
    await Promise.all(paths.map((path) => rm(path, { force: true })));
  }
});

test("an unknown account says so without a client error", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/library/no_such_account_e2e");
  await expect(page.getByText("That account doesn't exist.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the account gallery and viewer do not scroll sideways at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAccount(page);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await expect(page.getByRole("navigation", { name: "Jump to month" })).toBeHidden();

  await tile(page, single).click();
  const close = page.getByRole("dialog").getByRole("button", { name: "Close (Esc)" });
  await expect(close).toBeInViewport();
  expect(await overflow()).toBeLessThanOrEqual(0);
});

test("deleting asks first, from the viewer and from a selection", async ({ page }) => {
  const errors = watchErrors(page);
  await openAccount(page);
  const gone = async (name: string) =>
    (await page.request.get(`/api/media?account=${account}&path=Image/2026/${name}`)).status();
  const dialog: Locator = page.getByRole("dialog");

  await tile(page, single).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("still remembers it in the archive");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(await gone(single)).toBe(200);
  // The viewer's keys only work while focus is inside it. Soft, so the rest of the test still runs.
  const focusInViewer = () => dialog.evaluate((el) => el.contains(document.activeElement));
  expect.soft(await focusInViewer(), "focus stays in the viewer after Cancel").toBe(true);

  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toContainText(`of ${FILES - 1}`);
  expect(await gone(single)).toBe(404);
  await page.keyboard.press("Escape");
  await expect.soft(dialog, "Esc closes the viewer after a delete").toHaveCount(0, { timeout: 3_000 });
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Close (Esc)" }).click();

  await tile(page, stack[0]!).focus();
  await page.keyboard.press("Space");
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toContainText("2 files selected");
  await bar.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toContainText("Delete 2 files?");
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Deleted 2 files" })).toBeVisible();
  await expect(page.getByRole("group", { name: `${FILES - 3} files` })).toBeVisible();
  for (const name of stack) expect(await gone(name)).toBe(404);
  expect(errors).toEqual([]);
});
