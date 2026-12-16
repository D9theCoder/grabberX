/**
 * The installed app on an Android emulator against a throwaway PC: `npm run test:e2e`. See README.md, "Check it".
 *
 * The tests run in order and share the app's state (pairing first, then Classic, then Liquid Glass). Screenshots, the
 * phone's requests, the PC server's output and report.json land in e2e/.artifacts.
 */
import "./load-app.mjs";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findOrStartDevice, matching, PACKAGE, sleep } from "./lib/device.mjs";
import { ACCOUNTS, ThrowawayPc } from "./lib/pc.mjs";
import { PictureSite } from "./lib/site.mjs";

const sharp = createRequire(new URL("../../desktop/package.json", import.meta.url))("sharp");
const artifacts = fileURLToPath(new URL(".artifacts/", import.meta.url));
const apk = process.env.E2E_APK ?? fileURLToPath(new URL("../dist/grabberX-x86_64.apk", import.meta.url));

const MONTH = /^(January|February|March|April|May|June|July|August|September|October|November|December) 20\d\d$/;
const TILE = /^(Photo|Video) \d+_\d+\./;
const TABS = ["Library", "Favorites", "Download", "History"];

const log = (message) => console.log(`  ${message}`);
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

let device;
let pc;
const results = [];
const frameResults = [];
let latency = null;

/** E2E_ONLY="swipe,glass" runs just the tests whose names have one of these in them, after pairing and before the log check. */
const only = (process.env.E2E_ONLY ?? "")
  .split(",")
  .map((part) => part.trim().toLowerCase())
  .filter(Boolean);
const wanted = (name) => only.length === 0 || /^(Pairs with|No crashes)/.test(name) || only.some((part) => name.toLowerCase().includes(part));

async function test(name, body) {
  if (!wanted(name)) return;
  console.log(`\n▶ ${name}`);
  const started = Date.now();
  try {
    const detail = (await body()) ?? "";
    results.push({ test: name, result: "PASS", seconds: Math.round((Date.now() - started) / 1000), detail });
    console.log(`  ✓ ${detail}`);
  } catch (error) {
    results.push({ test: name, result: "FAIL", seconds: Math.round((Date.now() - started) / 1000), detail: error.message });
    console.log(`  ✗ ${error.message}`);
    await device.screenshot(join(artifacts, `failed-${results.length}.png`)).catch(() => {});
  }
}

const shot = async (name) => {
  const png = await device.screenshot(join(artifacts, `${name}.png`));
  log(`screenshot ${name}.png`);
  return png;
};

/** A small greyscale copy of one part of a screenshot, to tell a picture from a hole where one should be. */
const patch = (png, box) =>
  sharp(png).extract({ left: box.left, top: box.top, width: box.width, height: box.height }).resize(32, 32, { fit: "fill" }).greyscale().raw().toBuffer();
const spread = (pixels) => {
  const mean = pixels.reduce((sum, value) => sum + value, 0) / pixels.length;
  return Math.sqrt(pixels.reduce((sum, value) => sum + (value - mean) ** 2, 0) / pixels.length);
};
const difference = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
/** Flat colour: the test pictures never are. */
const BLANK = 6;

const tilesOf = (nodes) => matching(nodes, TILE);
/** Tiles wholly between the toolbar and the tab bar. */
const clearTiles = (nodes) => tilesOf(nodes).filter((tile) => tile.top > device.height * 0.13 && tile.bottom < device.height * 0.86);
const tabsShown = (nodes) => TABS.filter((label) => nodes.some((node) => node.desc === label && node.y > device.height * 0.85));
const card = (account) => new RegExp(`^${account}, \\d+ files?$`);
const coversOf = (nodes) => ACCOUNTS.map(({ name }) => matching(nodes, card(name))[0]).filter(Boolean);
const photoTiles = async () => clearTiles(await device.nodes()).filter((tile) => tile.desc.startsWith("Photo"));
const assertAlive = async (pid, message = "The app crashed or restarted.") => assert((await device.pid()) === pid, message);

async function assertNoFaults() {
  const { faults } = await device.faults();
  assert(faults.length === 0, `The log has errors: ${faults[0]}`);
}

/** Scrolls to `wanted` and taps it. */
async function press(wanted, options) {
  const node = await device.scrollTo(wanted, options);
  await device.tap(node.x, node.y);
  await sleep(700);
}

async function openApp() {
  await device.relaunch();
  await device.waitFor(card("aurora"), 40_000);
  await sleep(800);
}

async function openAlbum(account) {
  await openApp();
  await device.tapOn(card(account));
  await device.waitFor(TILE);
  await sleep(2000);
}

/** Every photo tile in full view has a picture in it. */
async function assertPictures(png, tiles) {
  const blank = [];
  for (const tile of tiles) if (spread(await patch(png, tile)) < BLANK) blank.push(tile.desc);
  assert(blank.length === 0, `${blank.length} of ${tiles.length} tiles are blank: ${blank.slice(0, 3).join(", ")}`);
}

/** The right picture is about 1 level of 255 from its file once both are shrunk; any other is 20 or more. */
const ANOTHER = 10;

/** An album's cover is the top of its card. */
const assertCovers = (png, cards) => assertPictures(png, cards.map((node) => ({ ...node, height: Math.round(node.width * 0.8) })));

/** Each tile shows the file its label names: a recycled one can be left with the picture it had before. */
async function assertOwnPictures(png, tiles) {
  const wrong = [];
  for (const tile of tiles) {
    const file = tile.desc.split(" ")[1].replace(",", "");
    const original = await sharp(join(pc.media, "aurora", "Image", file)).resize(32, 32).greyscale().raw().toBuffer();
    if (difference(await patch(png, tile), original) > ANOTHER) wrong.push(file);
  }
  assert(wrong.length === 0, `${wrong.length} of ${tiles.length} tiles show another file's picture: ${wrong.slice(0, 3).join(", ")}`);
}

async function pairs() {
  await device.shell(`pm clear ${PACKAGE}`);
  await device.launch();
  await device.waitFor("Pairing link", 60_000);
  const link = await pc.pairingLink();
  // A busy emulator can take the tap before the field is ready for the keys.
  for (let attempt = 0; attempt < 4; attempt++) {
    await device.tapOn("Pairing link");
    await sleep(1500);
    await device.type(link);
    if (await device.waitFor(link, 8_000).catch(() => null)) break;
  }
  await device.shell("input keyevent 66");
  await device.waitFor(card("aurora"), 60_000);
  await sleep(2500);
  const png = await shot("01-library");
  const covers = coversOf(await device.nodes());
  assert(covers.length === ACCOUNTS.length, "Not every account is in the library.");
  await assertCovers(png, covers);
  return `Paired; ${covers.length} accounts with covers`;
}

async function onlineThumbnails() {
  // The offline sync collects its own small thumbnails in the background, so it is paused first: what is left is
  // what the grid asks for.
  await device.tapOn("Offline on this phone");
  await device.tapOn("Pause sync");
  await device.waitFor("Resume sync");
  await device.tapOn("Done");
  await sleep(4000);
  const mark = pc.requests.length;
  // An album whose pictures haven't been shown, so none can come out of the image cache.
  await device.tapOn(card("harbor"));
  await device.waitFor(TILE);
  await sleep(4000);
  const tiles = clearTiles(await device.nodes());
  await assertPictures(await shot("02-online-thumbnails"), tiles);
  const made = pc.requests.slice(mark);
  const sharpOnes = made.filter((r) => r.url.startsWith("/api/media?") && /[?&]thumb=480(&|$)/.test(r.url));
  const small = made.filter((r) => r.url.startsWith("/m/api/offline/thumb"));
  const failed = sharpOnes.filter((r) => r.status !== 200);
  assert(sharpOnes.length >= tiles.length, `Only ${sharpOnes.length} requests for 480 px thumbnails for ${tiles.length} tiles.`);
  assert(failed.length === 0, `${failed.length} thumbnail requests failed (first: ${failed[0]?.status} ${failed[0]?.url}).`);
  assert(small.length === 0, `${small.length} requests for /m/api/offline/thumb while online.`);
  return `${sharpOnes.length} × /api/media?thumb=480 (all 200), 0 × /m/api/offline/thumb`;
}

async function pcRoutes() {
  const mark = pc.requests.length;
  await openApp();
  await device.tapOn("History");
  await device.waitFor(/^harbor, Failed$/);
  await device.waitFor(/^aurora, Done$/);
  await shot("03-history");
  await device.tapOn(/^aurora, Done$/);
  await device.waitFor("Run options");
  await device.waitFor("Log");
  await device.waitFor(/The last 40 lines/);
  await shot("04-run-detail");

  await openApp();
  await device.tapOn("Settings");
  await device.tapOn("Downloads");
  await device.waitFor("Runs at the same time", 30_000);
  await device.waitFor("Default media");
  await shot("05-pc-settings");

  const made = pc.requests.slice(mark).filter((r) => r.url.startsWith("/m/api/"));
  const bad = made.filter((r) => r.status >= 400);
  assert(bad.length === 0, `Failed requests: ${bad.map((r) => `${r.status} ${r.url}`).join(", ")}`);
  for (const [name, pattern] of [
    ["history", /^\/m\/api\/history$/],
    ["run", /^\/m\/api\/history\/[^/?]+$/],
    ["settings", /^\/m\/api\/settings$/],
  ]) {
    assert(made.some((r) => pattern.test(r.url) && r.status === 200), `The ${name} route was never answered.`);
  }
  return `History, one run and the PC settings rendered; ${made.length} /m/api requests, none failed`;
}

async function chooseLook(label) {
  await openApp();
  await device.tapOn("Settings");
  await device.tapOn("General");
  const choice = await device.scrollTo(label);
  await device.tap(choice.x, choice.y);
  await sleep(1500);
}

/** The Library as a list: its tools, a menu, and the bar that takes the tab bar's place while accounts are chosen. */
async function libraryList(look) {
  const pid = await device.pid();
  await openApp();
  await device.tapOn("List");
  try {
    await device.waitFor(/^Sort: /);
    await sleep(1200);
    await shot(`list-${look}`);
    let nodes = await device.nodes();
    const round = ["Settings", "Offline on this phone", "Library options", "Update all", ...(look === "glass" ? [/^Sort: /, /^Status/] : [])];
    for (const label of round) {
      const button = matching(nodes, label)[0];
      assert(button, `${label} isn't on screen.`);
      assert(Math.abs(button.width - button.height) <= 1, `${label} is ${button.width} by ${button.height} px, not a square.`);
    }
    assertCleanText(nodes, `${look}, the list`);

    await device.tapOn(/^Sort: /);
    await device.waitFor(/^Sort accounts$/i);
    await sleep(900);
    await shot(`list-${look}-sort`);
    await device.back();
    await sleep(900);

    await device.tapOn("Select aurora");
    await device.waitFor("1 selected");
    await sleep(700);
    await shot(`list-${look}-selected`);
    nodes = await device.nodes();
    assert(matching(nodes, "Update 1 selected account").length === 1, "The chosen account can't be updated.");
    assert(matching(nodes, "Clear selection").length === 1, "The selection can't be cleared.");
    assert(tabsShown(nodes).length === 0, `The tab bar is still there while choosing: ${tabsShown(nodes)}`);
    await device.back();
    await sleep(900);
    nodes = await device.nodes();
    assert(matching(nodes, "1 selected").length === 0, "Back didn't clear the selection.");
    assert(tabsShown(nodes).length === 4, "The tab bar didn't come back.");
  } finally {
    await device.tapOn("Grid").catch(() => {});
  }
  await assertAlive(pid);
  return `${look}: round buttons are square, the sort menu opens, choosing shows its bar and Back clears it`;
}

const SLIDERS = ["Transparency", "Blur", "Edge bending", "Color fringe", "Magnify", "Color strength", "Shine", "Shadow"];
const VALUE = /^(Standard|\d+%|\d+ px)$/;

/** The slider called `label`, scrolled into view, and the value written above it. */
async function slider(label) {
  const isSlider = new RegExp(`^${label}(,.*)?$`);
  for (let i = 0; i < 16; i++) {
    const nodes = await device.nodes();
    const track = nodes.find((node) => node.desc && isSlider.test(node.desc) && node.width > device.width * 0.6);
    if (track && track.top > device.height * 0.18 && track.bottom < device.height * 0.84) {
      const value = nodes.find((node) => VALUE.test(node.text) && node.bottom <= track.top + 15 && node.bottom > track.top - 100);
      return { track, value: value?.text };
    }
    await device.drag(track && track.top < device.height * 0.18 ? -0.2 : 0.2);
  }
  throw new Error(`No slider called ${label}.`);
}

async function liquidGlass() {
  const pid = await device.pid();
  await device.tapOn("Settings").catch(() => {});
  await device.tapOn("General");
  const choice = await device.scrollTo("Liquid Glass");
  await device.tap(choice.x, choice.y);
  await sleep(1500);

  const choose = async (label, options) => {
    await press(label, options);
    assert(matching(await device.nodes(), label).some((node) => node.checked), `${label} didn't become the choice.`);
  };
  /** The pixels of the glass preview: the panel of stripes with two pieces of glass on it. */
  const preview = async (name) => {
    const pill = await device.scrollTo("Preview", { up: true });
    await sleep(600);
    const png = await shot(name);
    return sharp(png)
      .extract({ left: 60, top: pill.y - 130, width: device.width - 120, height: 260 })
      .greyscale()
      .raw()
      .toBuffer();
  };
  const redrawn = (a, b, what) => assert(difference(a, b) > 0.5, `The preview looks the same ${what}.`);

  await device.scrollTo("Frosted");
  const standard = await preview("06-glass-standard");
  await device.scrollTo("Frosted");
  for (const style of ["Clear", "Frosted"]) await choose(style);
  await press("Tint: Pink");
  redrawn(standard, await preview("07-glass-frosted-pink"), "frosted and pink as standard");

  await press("Fine-tune");
  const changed = [];
  for (const label of SLIDERS) {
    const before = await slider(label);
    await device.tap(before.track.left + before.track.width * 0.8, before.track.y);
    await sleep(700);
    const after = await slider(label);
    assert(after.value && after.value !== before.value, `${label} stayed at ${before.value}.`);
    changed.push(`${label} ${after.value}`);
  }
  // The bend can only be seen through glass that isn't blurred, and the sliders left it blurred.
  await choose("Clear", { up: true });
  const bends = [];
  for (const bend of ["Rim", "Bezel", "Radial"]) {
    await choose(bend);
    bends.push(await preview(`08-glass-${bend.toLowerCase()}`));
  }
  redrawn(bends[0], bends[1], "with Bezel as with Rim");
  redrawn(bends[1], bends[2], "with Radial as with Bezel");
  await choose("Rim");
  await press("Selected tab color: Purple", { up: true });
  await press("Touch and motion");
  for (const label of ["Light follows touch", "Buttons stretch when pressed"]) {
    await press(label);
    await press(label);
  }
  await press("Reset the glass");
  await device.scrollTo("Transparency", { up: true });
  assert((await slider("Transparency")).value === "Standard", "Reset didn't bring back the standard glass.");

  await assertAlive(pid, "The app restarted while the glass was being changed.");
  await assertNoFaults();
  return `3 styles, tint, ${changed.length} sliders, 3 bend shapes, 2 switches, tab color and Reset; no crash`;
}

const OFF_TITLE = "Downloads are off for this phone";
const FINISHED_RUN = /^aurora, Done$/;
const pageTitle = (nodes) => nodes.find((node) => node.text === "Download" && node.y < device.height * 0.3);
/** The top of the tab bar's labels, which is where nothing of the page may reach at rest. */
const tabsTop = (nodes) => Math.min(...TABS.flatMap((label) => matching(nodes, label).filter((node) => node.y > device.height * 0.85).map((node) => node.top)));

/** A glass lens draws the chosen option's label again, sharp, exactly over the one it bends: one label, not two. */
const sameLabel = (a, b) =>
  a.text === b.text && Math.abs(a.left - b.left) <= 2 && Math.abs(a.top - b.top) <= 2 && Math.abs(a.right - b.right) <= 2 && Math.abs(a.bottom - b.bottom) <= 2;

/** Text drawn over other text, or past the screen's edge. The keyboard's keys are off the screen's own tree, so it must be closed. */
function textProblems(nodes) {
  const texts = nodes.filter((node) => node.text && node.width > 0 && node.height > 0 && node.bottom > 0 && node.top < device.height);
  const problems = [];
  for (const [i, a] of texts.entries()) {
    if (a.left < 0 || a.right > device.width) problems.push(`"${a.text}" runs past the screen's edge (${a.left}..${a.right} of ${device.width})`);
    for (const b of texts.slice(i + 1)) if (overlap(a, b) && !sameLabel(a, b)) problems.push(`"${a.text}" is drawn over "${b.text}"`);
  }
  return problems;
}

/** The difference between the lightest and the darkest pixel in a node: a title in full ink has all of it, a faded one little. */
async function contrastOf(png, node) {
  const grey = await sharp(png)
    .extract({ left: Math.max(0, node.left), top: Math.max(0, node.top), width: Math.min(node.width, device.width - node.left), height: node.height })
    .greyscale()
    .raw()
    .toBuffer();
  let [low, high] = [255, 0];
  for (const value of grey) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return high - low;
}

async function openDownload() {
  await openApp();
  await device.tapOn("Download");
  await device.waitFor("Download options");
}

/** The title sits clear of the header's button and is drawn in full ink. */
async function assertTitle(png, nodes, what) {
  const title = pageTitle(nodes);
  const button = matching(nodes, "Download options")[0];
  assert(title && button, `${what}: the title or the header's button isn't on screen.`);
  assert(title.top >= button.bottom - 2, `${what}: the title starts at ${title.top}, above where the header's button ends (${button.bottom}).`);
  const contrast = await contrastOf(png, title);
  assert(contrast > 150, `${what}: the title is washed out (${contrast} of 255 between its lightest and darkest pixel).`);
}

async function downloadOff(look, dark) {
  const what = `${look}, ${dark ? "dark" : "light"}, downloads off`;
  await openDownload();
  await device.waitFor(OFF_TITLE);
  await device.waitFor(FINISHED_RUN);
  await sleep(600);
  const png = await shot(`download-${look}-${dark ? "dark" : "light"}-off`);
  const nodes = await device.nodes();
  await assertTitle(png, nodes, what);

  assert(matching(nodes, OFF_TITLE).length === 1, `${what}: the notice's title is on screen ${matching(nodes, OFF_TITLE).length} times.`);
  const how = matching(nodes, /Can start downloads/);
  const shown = [...new Set(nodes.map((node) => node.text || node.desc).filter(Boolean))].join(" | ");
  assert(how.length === 1, `${what}: the switch to turn on is named ${how.length} times, not once. On screen: ${shown}`);
  assert(
    !nodes.some((node) => node.desc && ["Download", "Preview files", "Queue"].includes(node.desc) && node.y < device.height * 0.85),
    `${what}: a button for something that can't be done is on screen.`,
  );
  assert(tabsShown(nodes).length === 4, `${what}: the tab bar shows only ${tabsShown(nodes).join(", ")}.`);
  const run = matching(nodes, FINISHED_RUN)[0];
  assert(run && run.bottom < tabsTop(nodes), `${what}: the recent runs aren't clear of the tab bar.`);
  assertCleanText(nodes, what);
}

function assertCleanText(nodes, what) {
  const problems = textProblems(nodes);
  assert(problems.length === 0, `${what}: ${problems.slice(0, 3).join("; ")}`);
}

/** Scrolls until the page's title is under the status bar, and says what is drawn where the clock is. */
async function assertStatusBarClear(look, name) {
  const x = device.width / 2;
  let nodes = await device.nodes();
  const button = matching(nodes, "Download options")[0];
  const statusBar = Math.round(button.top - 4 * device.density);
  for (let i = 0; i < 8 && !(pageTitle(nodes)?.top < statusBar - 4 * device.density); i++) {
    await device.swipe(x, device.height * 0.58, x, device.height * 0.48, 800);
    await sleep(500);
    nodes = await device.nodes();
  }
  const title = pageTitle(nodes);
  assert(title && title.top < statusBar - 4 * device.density, `${name}: the page didn't scroll its title up to the status bar.`);
  const png = await shot(`download-${look}-${name}`);
  // Away from the clock and the icons: whatever is drawn there must be the paper alone.
  const strip = { left: Math.round(device.width * 0.28), top: 2, width: Math.round(device.width * 0.17), height: Math.max(4, statusBar - 6) };
  const grey = await sharp(png).extract(strip).greyscale().raw().toBuffer();
  const mean = grey.reduce((sum, value) => sum + value, 0) / grey.length;
  const off = grey.reduce((most, value) => Math.max(most, Math.abs(value - mean)), 0);
  assert(off <= 4, `${name}: the title shows through behind the status bar (${off.toFixed(0)} of 255 away from the paper).`);
}

async function downloadOn(look, dark, deep) {
  const what = `${look}, ${dark ? "dark" : "light"}, downloads on`;
  const tag = `download-${look}-${dark ? "dark" : "light"}`;
  await openDownload();
  await device.waitFor(FINISHED_RUN);
  await sleep(600);
  const png = await shot(`${tag}-on`);
  let nodes = await device.nodes();
  await assertTitle(png, nodes, what);
  assert(matching(nodes, OFF_TITLE).length === 0, `${what}: the notice says downloads are off.`);

  const buttons = () => {
    const preview = matching(nodes, "Preview files")[0];
    const download = nodes.find((node) => (node.desc === "Download" || node.desc === "Queue") && node.y < device.height * 0.85);
    assert(preview && download, `${what}: the Preview files and Download buttons aren't both on screen.`);
    return { preview, download };
  };
  const { preview, download } = buttons();
  const dp = device.density;
  assert(Math.abs(preview.y - download.y) <= 4, `${what}: the buttons aren't in one row (${preview.y} and ${download.y}).`);
  assert(preview.right <= download.left, `${what}: the buttons touch or overlap.`);
  assert(download.width > preview.width, `${what}: Download isn't the wider button.`);
  assert(preview.height >= 44 * dp && download.height >= 44 * dp, `${what}: a button is shorter than a thumb (${preview.height}, ${download.height} px).`);
  assert(preview.left >= 15 * dp && download.right <= device.width - 15 * dp, `${what}: the buttons go past the page's margins.`);
  assert(download.bottom < tabsTop(nodes) - 8 * dp, `${what}: the buttons are too close to the tab bar (${download.bottom} against ${tabsTop(nodes)}).`);
  assert(!preview.enabled && !download.enabled, `${what}: the buttons are on with nothing entered.`);
  assertCleanText(nodes, what);

  if (deep) {
    await device.tapOn("Account");
    await device.type("kitaro_cos");
    await device.waitFor(/^New account · will create kitaro_cos\/$/, 20_000);
    await sleep(500);
    await shot(`${tag}-typed`);
    nodes = await device.nodes();
    const typed = buttons();
    assert(typed.preview.enabled && typed.download.enabled, `${what}: the buttons stayed off with an account entered.`);
    // Classic keeps the content below its header; only Liquid Glass lets the title scroll up to the status bar. With the keyboard up the page is taller than the screen.
    if (look === "glass") await assertStatusBarClear(look, `${dark ? "dark" : "light"}-scrolled`);
    if ((await device.shell("dumpsys input_method")).includes("mInputShown=true")) await device.back();
    await sleep(600);
    assertCleanText(await device.nodes(), `${what}, with the keyboard closed`);
  }
}

async function downloadScreen(look) {
  const steps = [];
  try {
    for (const dark of [false, true]) {
      await device.nightMode(dark ? "yes" : "no");
      await sleep(1000);
      await downloadOff(look, dark);
    }
    steps.push("off: title clear and in full ink, one notice, no buttons, runs above the tabs");
    await pc.allowDownloads(true);
    for (const dark of [false, true]) {
      await device.nightMode(dark ? "yes" : "no");
      await sleep(1000);
      await downloadOn(look, dark, !dark);
    }
    steps.push(`on: buttons in one row clear of the tab bar, typing enables them${look === "glass" ? ", the status bar stays clear when scrolled" : ""}`);
  } finally {
    await pc.allowDownloads(false).catch(() => {});
    await device.nightMode("auto");
    await openApp().catch(() => {});
  }
  return `${look}, light and dark; ${steps.join("; ")}`;
}

/** Enters a link under "Other URL" and starts it on this phone. */
async function downloadLink(url, { here = false } = {}) {
  await device.tapOn("Download");
  await device.waitFor("Run on");
  if (here) await device.tapOn("This phone");
  if (!(await device.nodes()).some((node) => node.desc === "Page URL")) {
    await press(/^Site/);
    await device.tapOn("Other URL");
    await sleep(700);
  }
  await press("Page URL", { up: true });
  // Over whatever an earlier link left there.
  await device.shell("input keycombination 113 29; input keyevent 67");
  await device.type(url);
  if ((await device.shell("dumpsys input_method")).includes("mInputShown=true")) await device.back();
  await sleep(500);
  // The page's title and the tab have the same word; the button is the lowest one above the tabs.
  const button = matching(await device.nodes(), "Download").filter((node) => node.y < device.height * 0.85 && node.enabled).at(-1);
  assert(button && button.top > device.height * 0.3, "There is no Download button.");
  await device.tap(button.x, button.y);
}

/**
 * The whole way of a file: gallery-dl is fetched, downloads from a site while the PC is out of reach, the picture is
 * in the library from the phone's own storage, and it reaches the PC once that is back.
 */
async function ownDownloads() {
  const site = new PictureSite();
  await site.start();
  cleanups.push(() => site.stop());
  await device.adb("reverse", `tcp:${site.port}`, `tcp:${site.port}`);
  await pc.allowDownloads(true);
  await device.shell(`pm grant ${PACKAGE} android.permission.POST_NOTIFICATIONS`).catch(() => {});
  await openApp();
  // Long enough for the phone to learn the PC's accounts first.
  await device.until("the phone to read the PC's archives", async () => pc.requests.some((r) => r.url.startsWith("/m/api/phone/archive") && r.status === 200), 60_000);

  pc.plug(false);
  await openApp();
  await device.tapOn("Download");
  await device.waitFor(/Saved here, then sent to your PC/, 40_000);
  await shot("own-01-run-on-phone");
  await downloadLink(site.url("small.jpg"));
  await device.waitFor(/on this phone/, 60_000);
  await shot("own-02-queued");
  await device.until("the phone to fetch the picture", async () => site.served("small.jpg") > 0, 180_000);
  await device.tapOn("History");
  await device.waitFor(/^127.*small.*, Done$/, 60_000);
  await shot("own-03-history");
  await downloadLink(site.url("big.jpg"));
  await device.until("the phone to fetch the big picture", async () => site.served("big.jpg") > 0, 60_000);
  // Asked for again, the phone's own record says it is here already.
  await device.tapOn("History");
  await device.waitFor(/^127.*big.*, Done$/, 60_000);
  await device.tapOn(/^127.*big.*, Done$/);
  await device.waitFor("Log");
  await device.waitFor(/It goes to your PC when it's in reach/);
  await shot("own-04-run");

  await openApp();
  const album = /^127[^,]*small[^,]*, 1 file/;
  await device.waitFor(album, 30_000);
  await device.waitFor(/^127[^,]*big[^,]*, 1 file/);
  await shot("own-05-library");
  await device.tapOn(album);
  await device.waitFor(TILE);
  await sleep(1500);
  const png = await shot("own-06-album");
  await assertPictures(png, clearTiles(await device.nodes()));
  await device.tapOn(TILE);
  await sleep(2000);
  await shot("own-07-viewer");
  await device.back();

  // A slow one is stopped halfway, and leaves nothing behind.
  await openApp();
  await downloadLink(site.url("slow.jpg"));
  await device.until("the slow picture to start", async () => site.asked("slow.jpg") > 0, 60_000);
  await device.tapOn("History");
  await device.tapOn(/^127.*, Running$/, 30_000);
  await device.tapOn("Stop");
  await device.waitFor(/^Stopped/, 20_000);
  await shot("own-08-stopped");
  const left = await device.shell(`ls /data/data/${PACKAGE}/no_backup/phone/parts | wc -l`).catch(() => "0");
  assert(Number(left.trim()) === 0, "The stopped download left unfinished files.");

  await openApp();
  await device.tapOn("Settings");
  await device.tapOn("Phone");
  await device.waitFor("Sync with your PC");
  await shot("own-09-settings-waiting");
  const mark = pc.requests.length;
  pc.plug(true);
  await openApp();
  const folders = ["127.0.0.1_small.jpg", "127.0.0.1_big.jpg"];
  const onPc = (folder) => readdir(join(pc.media, folder, "Image")).then((names) => names.filter((name) => name.endsWith(".jpg")), () => []);
  await device.until("both files to reach the PC", async () => (await Promise.all(folders.map(onPc))).every((names) => names.length === 1), 120_000, 1000);
  for (const folder of folders) {
    const [name] = await onPc(folder);
    assert(site.isOwn(await readFile(join(pc.media, folder, "Image", name))), `${name} isn't the picture the site has.`);
  }
  await device.until("the run to be told to the PC", async () => pc.requests.slice(mark).filter((r) => r.url === "/m/api/phone/run" && r.status === 200).length >= 4, 60_000);
  const { DatabaseSync } = await import("node:sqlite");
  for (const folder of folders) {
    const ledger = new DatabaseSync(join(pc.media, folder, "archive.sqlite3"), { readOnly: true });
    const entries = ledger.prepare("SELECT entry FROM archive").all();
    ledger.close();
    assert(entries.length === 1, `${folder}'s archive on the PC has ${entries.length} entries, not 1.`);
  }
  const refused = pc.requests.slice(mark).filter((r) => r.url.startsWith("/m/api/phone/") && r.status >= 400);
  assert(refused.length === 0, `The PC refused ${refused.map((r) => `${r.status} ${r.url}`).join(", ")}`);

  // Downloaded again on the phone, nothing is fetched: both know the file.
  const before = site.asked("small.jpg");
  await downloadLink(site.url("small.jpg"), { here: true });
  await device.tapOn("History");
  await sleep(6000);
  assert(site.asked("small.jpg") === before, "A file that is here was downloaded again.");

  await openApp();
  await device.tapOn("Settings");
  await device.tapOn("Phone");
  await device.waitFor(/Your PC has every file/, 30_000);
  await shot("own-10-settings-synced");
  await device.tapOn("Delete this phone's copies of what the PC has");
  await sleep(700);
  await shot("own-11-free-up");
  await device.tapOn("Free up");
  await device.waitFor("Nothing yet.", 20_000);
  await openApp();
  await device.tapOn(album);
  await device.waitFor(TILE);
  await sleep(2500);
  await assertPictures(await shot("own-12-from-the-pc"), clearTiles(await device.nodes()));
  return `gallery-dl fetched, 2 files saved without the PC, 1 stopped cleanly, both synced byte for byte, then freed`;
}

/** The month names on screen: the pill in the toolbar, and the titles in the grid. */
function months(nodes) {
  const back = matching(nodes, "Back to Library")[0];
  assert(back, "The album's toolbar isn't on screen.");
  const all = nodes.filter((node) => MONTH.test(node.text));
  const inToolbar = (node) => node.y > back.top - 10 && node.y < back.bottom + 10 && node.left >= back.right;
  return { back, pills: all.filter(inToolbar), titles: all.filter((node) => !inToolbar(node)) };
}

const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const monthNumber = (title) => new Date(`1 ${title}`).getTime();

async function monthsAndTabBar() {
  await openAlbum("aurora");
  let nodes = await device.nodes();
  assert(months(nodes).pills.length === 0, "A month pill shows while the album's large title is still there.");
  assert(tabsShown(nodes).length === 4, `At the top the tab bar shows only ${tabsShown(nodes).join(", ")}.`);
  await shot("09-album-top");

  const pills = [];
  let before = null;
  const inspect = async (step) => {
    nodes = await device.nodes();
    const { back, pills: pill, titles } = months(nodes);
    assert(pill.length <= 1, `${pill.length} month pills at once (${step}).`);
    for (const [i, title] of titles.entries()) {
      assert(!titles.slice(i + 1).some((other) => overlap(title, other)), `Month titles overlap (${step}): ${title.text}`);
    }
    const below = titles.filter((title) => title.top >= back.bottom);
    assert(new Set(below.map((t) => t.text)).size === below.length, `The same month is written twice (${step}).`);
    if (pill[0]) assert(!below.some((t) => t.text === pill[0].text), `${pill[0].text} is in the toolbar and again in the grid (${step}).`);
    // A title pinned over the photos stays put while the tiles move.
    const where = tilesOf(nodes).map((t) => `${t.desc}@${t.top}`).join();
    if (before && before.where !== where) {
      const stuck = titles.find((title) => before.titles.some((t) => t.text === title.text && Math.abs(t.top - title.top) < 6));
      assert(!stuck, `${stuck?.text} stayed in place while the grid scrolled (${step}).`);
    }
    before = { where, titles };
    return pill[0]?.text ?? null;
  };

  for (let i = 1; i <= 9; i++) {
    await device.drag(0.45);
    await sleep(500);
    pills.push(await inspect(`scrolling down, step ${i}`));
    if (i === 1) assert(tabsShown(nodes).join() === "Library", `The tab bar didn't shrink on the way down: ${tabsShown(nodes)}`);
    if (i % 3 === 0) await shot(`10-album-scrolled-${i / 3}`);
  }
  const seen = [...new Set(pills.filter(Boolean))];
  assert(pills.slice(2).every(Boolean), "The month pill went away in the middle of the album.");
  assert(seen.length >= 3, `The pill only ever said ${seen.join(", ")}.`);
  assert(
    seen.every((title, i) => i === 0 || monthNumber(title) < monthNumber(seen[i - 1])),
    `Going down, the months didn't get older: ${seen.join(", ")}`,
  );

  // To the very end, and then against it.
  const x = device.width / 2;
  let last = "";
  for (let i = 0; i < 20; i++) {
    for (let flick = 0; flick < 2; flick++) await device.swipe(x, device.height * 0.75, x, device.height * 0.25, 80);
    await sleep(1200);
    const where = tilesOf(await device.nodes()).map((t) => `${t.desc}@${t.top}`).join();
    if (where === last) break;
    last = where;
  }
  for (let bounce = 0; bounce < 3; bounce++) await device.swipe(x, device.height * 0.7, x, device.height * 0.3, 120);
  await sleep(1500);
  nodes = await device.nodes();
  assert(tabsShown(nodes).join() === "Library", `The tab bar didn't stay small at the bottom: ${tabsShown(nodes)}`);
  await shot("11-album-bottom");

  await device.drag(-0.3);
  await sleep(800);
  nodes = await device.nodes();
  assert(tabsShown(nodes).length === 4, `The tab bar didn't come back on the way up: ${tabsShown(nodes)}`);
  await shot("12-album-scrolled-up");
  for (let i = 0; i < 20 && months(nodes).pills.length > 0; i++) {
    await device.swipe(x, device.height * 0.3, x, device.height * 0.8, 120);
    await sleep(900);
    nodes = await device.nodes();
  }
  assert(months(nodes).pills.length === 0, "The month pill didn't leave at the top.");
  return `Pill went ${seen.join(" → ")}; one label, nothing pinned; tab bar shrank, held at the end and came back`;
}

/** The header's Back button: an icon called "Back to Library" in Liquid Glass, and the previous screen's name in Classic. */
const backOf = (nodes) =>
  nodes.find((node) => node.desc && (/^Back to (Library|History)$/.test(node.desc) || (/^(Library|History)$/.test(node.desc) && node.y < device.height * 0.2)));

/** Where the stack is. A screen with a Back button is told apart by what is on it, and one without by its own contents. */
function stackAt(nodes) {
  const back = backOf(nodes);
  if (!back) return matching(nodes, card("aurora")).length > 0 ? "library" : matching(nodes, /^aurora, Done$/).length > 0 ? "history" : "unknown";
  if (back.desc.endsWith("History")) return "run";
  return tilesOf(nodes).length > 0 ? "account" : "settings";
}

/** Near the left side but clear of the system's Back gesture at the edge: where the app once had a swipe back. */
const SWIPE_FROM_DP = 64;

const waitForBack = () => device.until("the header's Back button", async () => backOf(await device.nodes()), 20_000, 300);

async function noSwipeBack(look) {
  const { width, height } = device;
  const from = Math.round(SWIPE_FROM_DP * device.density);
  const y = Math.round(height * 0.55);
  const held = Boolean(await device.touchScreen());

  const screens = [
    {
      name: "settings",
      expected: "settings",
      under: "library",
      push: async () => {
        await openApp();
        await device.tapOn("Settings");
        await waitForBack();
      },
    },
    {
      name: "run",
      expected: "run",
      under: "history",
      push: async () => {
        await openApp();
        await device.tapOn("History");
        await device.tapOn(/^aurora, Done$/);
        await device.waitFor("Run options");
      },
    },
    {
      name: "album",
      expected: "account",
      under: "library",
      push: async () => {
        await openApp();
        await device.tapOn(card("aurora"));
        // The album is still fading in around the cover on its way to its tile.
        await sleep(60);
        await shot(`28-album-opening-${look}`);
        await device.waitFor(TILE);
      },
    },
  ];

  for (const { name, expected, under, push } of screens) {
    const at = async (settle = 1300) => {
      await sleep(settle);
      return device.nodes();
    };
    const leave = async (how, act) => {
      await push();
      await sleep(1500);
      let nodes = await device.nodes();
      assert(stackAt(nodes) === expected, `${name}: the screen reads as ${stackAt(nodes)}, not ${expected}.`);
      const rest = backOf(nodes).left;

      if (held) {
        await device.down(from, y);
        await device.slide(from + width * 0.6, y);
        await sleep(300);
        await shot(`24-no-swipe-${look}-${name}`);
        nodes = await device.nodes();
        assert(Math.abs(backOf(nodes).left - rest) <= 3, `${name}: a sideways drag moved the screen ${backOf(nodes).left - rest} px.`);
        await device.up();
      }
      await device.swipe(from, y, width * 0.85, y, 200);
      nodes = await at();
      assert(stackAt(nodes) === expected, `${name}: a swipe from the left side left the screen for ${stackAt(nodes)}.`);

      await act(backOf(nodes));
      nodes = await at();
      assert(stackAt(nodes) === under, `${name}: ${how} left the stack on ${stackAt(nodes)}, not ${under}.`);
      assert(tabsShown(nodes).length === 4, `${name}: after ${how} the tab bar shows only ${tabsShown(nodes).join(", ")}.`);
      if (under === "library") {
        const covers = coversOf(nodes);
        assert(covers.length === ACCOUNTS.length, `${name}: not every album's card is back.`);
        await assertCovers(await shot(`25-after-back-${look}-${name}`), covers);
      }
    };
    await leave("Android's Back", async () => {
      await device.back();
      await sleep(110);
      await shot(`26-${name}-leaving-by-back-${look}`);
    });
    await leave("the header's Back button", (button) => device.tap(button.x, button.y));
  }

  await assertNoFaults();
  return `settings, run and album stay under a swipe from the left side${held ? "" : " (no root: held drags skipped)"}; Android's Back and the header's button leave them`;
}

async function sidewaysTouches() {
  const { width, height } = device;
  const from = Math.round(SWIPE_FROM_DP * device.density);
  await openAlbum("aurora");
  await device.drag(0.3);
  await sleep(2000);
  const tiles = await photoTiles();
  assert(tiles.length >= 6, "Not enough tiles to tap.");
  const pid = await device.pid();

  // The viewer's own paging, whichever way it goes, never takes the album away.
  const file = /^\d+_\d+\.\w+$/;
  // A video in the middle has no name in the tree, so the next file only has to be another one.
  const current = (nodes) => nodes.filter((node) => node.desc && file.test(node.desc) && node.left < width / 2 && node.right > width / 2).map((node) => node.desc)[0];
  await device.tap(tiles[3].x, tiles[3].y);
  await device.waitFor("Close");
  await sleep(1800);
  const first = current(await device.nodes());
  await device.swipe(width * 0.85, height / 2, width * 0.15, height / 2, 250);
  await sleep(1200);
  let nodes = await device.nodes();
  const second = current(nodes);
  assert(matching(nodes, "Close").length > 0 && stackAt(nodes) !== "library", "A swipe in the viewer left it.");
  await shot("27-viewer-after-swipe-left");
  assert(first && second !== first, `A swipe left in the viewer didn't move on from ${first}.`);
  await device.swipe(from, height / 2, width * 0.85, height / 2, 250);
  await sleep(1200);
  nodes = await device.nodes();
  assert(matching(nodes, "Close").length > 0, "A swipe right from the left side closed the viewer.");
  assert(current(nodes) === first, `A swipe right from the left side didn't go back to ${first} (it shows ${current(nodes)}).`);
  await device.tapOn("Close");
  await sleep(1200);
  nodes = await device.nodes();
  assert(stackAt(nodes) === "account", `After the viewer, the stack is on ${stackAt(nodes)}.`);

  // Drag to select takes sideways touches too, and also leaves the album where it is.
  await device.tapOn("Select");
  await device.waitFor("Select items");
  const row = (await photoTiles())[0];
  await device.swipe(from, row.y, width * 0.9, row.y, 700);
  await sleep(1200);
  nodes = await device.nodes();
  assert(matching(nodes, /selected$/).length > 0 || matching(nodes, "Select items").length > 0, "Selecting left the album.");
  assert(tilesOf(nodes).length > 0 && matching(nodes, "Cancel").length > 0, "A drag to select from the left side took the album away.");
  await device.tapOn("Cancel");
  await sleep(1000);
  assert(stackAt(await device.nodes()) === "account", "Cancel didn't come back to the album.");
  await assertAlive(pid);

  // A slider's own drag, begun at the left side, moves the slider and not the screen.
  await openApp();
  const again = await device.pid();
  await device.tapOn("Settings");
  await waitForBack();
  await sleep(1500);
  await press("Fine-tune");
  const before = await slider("Blur");
  const begin = Math.round(before.track.left + 16 * device.density);
  await device.swipe(begin, before.track.y, width * 0.8, before.track.y, 600);
  await sleep(1000);
  const after = await slider("Blur");
  assert(stackAt(await device.nodes()) === "settings", "Dragging a slider from the left side took Settings away.");
  assert(after.value && after.value !== before.value, `Dragging the slider from the left side left it at ${before.value}.`);
  await press("Reset the glass");
  await assertAlive(again);
  return "paging the viewer both ways, a drag to select and a slider's drag, from the left side, keep their screens open";
}

async function rapidOpenClose() {
  await openAlbum("aurora");
  await device.drag(0.3);
  await sleep(2500);
  const tiles = await photoTiles();
  assert(tiles.length >= 6, "Not enough tiles to tap.");
  const baseline = await shot("13-before-rapid-open-close");
  await assertPictures(baseline, tiles);
  const pid = await device.pid();
  const mark = pc.requests.length;

  // From "Back before the picture has landed" to "Back well after", and the next tap while the last is still leaving.
  const waits = [150, 180, 220, 260, 320, 400, 150, 550, 200, 170];
  const script = waits.map((wait, i) => {
    const tile = tiles[(i * 5) % tiles.length];
    return `input tap ${tile.x} ${tile.y}; sleep ${wait / 1000}; input keyevent 4; sleep ${(i % 3) * 0.12 + 0.08}`;
  });
  await device.shell(script.join("; "));
  await sleep(2500);

  const nodes = await device.nodes();
  await assertAlive(pid);
  assert(matching(nodes, "Close").length === 0, "A viewer was left open.");
  assert(matching(nodes, "Back to Library").length === 1, "The app left the album.");
  const png = await shot("14-after-rapid-open-close");
  const ghosts = [];
  for (const tile of tiles) {
    const now = await patch(png, tile);
    const was = await patch(baseline, tile);
    if (spread(now) < BLANK || difference(now, was) > 12) ghosts.push(`${tile.desc} (differs by ${difference(now, was).toFixed(0)})`);
  }
  assert(ghosts.length === 0, `${ghosts.length} tiles didn't come back: ${ghosts.join(", ")}`);
  const opened = pc.requests.slice(mark).filter((r) => r.url.startsWith("/api/media?") && !r.url.includes("thumb=")).length;
  assert(opened > 0, "No photo was ever asked for in full, so no viewer opened.");

  // The same with an album's cover, which flies from its card.
  await openApp();
  const start = coversOf(await device.nodes());
  const flights = [0.2, 0.35, 0.5, 0.25, 0.7].map((wait, i) => {
    const cover = start[i % start.length];
    return `input tap ${cover.x} ${cover.y}; sleep ${wait}; input keyevent 4; sleep 0.6`;
  });
  await device.shell(flights.join("; "));
  await sleep(2500);
  const after = coversOf(await device.nodes());
  assert(after.length === ACCOUNTS.length, "The app didn't come back to the library.");
  await assertCovers(await shot("15-covers-after-rapid-open-close"), after);
  return `10 photo and 5 album open/Back cycles; all ${tiles.length} tiles and ${after.length} covers drawn, no crash`;
}

async function measure(scenario, action) {
  await device.resetFrames();
  await action();
  await sleep(800);
  const f = await device.frames();
  assert(f.frames > 0, `No frames were drawn during ${scenario}.`);
  frameResults.push({ scenario, frames: f.frames, "janky %": f.jankyPercent, "p50 ms": f.p50, "p90 ms": f.p90, "p95 ms": f.p95, "p99 ms": f.p99 });
}

async function frameTiming() {
  log("Waiting for the PC to finish preparing thumbnails and copies");
  await pc.quiet();
  await openAlbum("aurora");
  const { width, height } = device;
  const x = width / 2;
  const flings = async () => {
    for (const [from, to] of [
      [0.78, 0.25],
      [0.35, 0.85],
    ]) {
      for (let i = 0; i < 6; i++) {
        await device.swipe(x, height * from, x, height * to, 120);
        await sleep(450);
      }
    }
  };
  // Once to bring the pictures into the cache, then the measured pass.
  await flings();
  await sleep(1500);
  await measure("grid flings, Liquid Glass", flings);

  // A fresh start at the top of the album; from here on the app must stay the same process.
  await openAlbum("aurora");
  const pid = await device.pid();
  await device.drag(0.3);
  await sleep(2000);
  const tiles = await photoTiles();
  await measure("open and close a photo ×6", async () => {
    for (let i = 0; i < 6; i++) {
      const tile = tiles[(i * 4 + 1) % tiles.length];
      await device.tap(tile.x, tile.y);
      await sleep(900);
      await device.back();
      await sleep(800);
    }
  });

  const times = [];
  for (let i = 0; i < 7; i++) {
    const tile = tiles[(i * 4 + 1) % tiles.length];
    const time = await device.tapAndTime(tile.x, tile.y);
    if (time) times.push(time);
    await device.back();
    await sleep(900);
  }
  assert(times.length >= 4, "The viewer's opening couldn't be timed.");
  const median = (key) => Math.round(times.map((t) => t[key]).sort((a, b) => a - b)[Math.floor(times.length / 2)]);
  latency = { samples: times.length, "tap to first frame ms": median("first"), "tap to settled ms": median("settled") };
  assert(latency["tap to first frame ms"] < 1000, `The viewer took ${latency["tap to first frame ms"]} ms to start opening.`);

  await device.tap(tiles[1].x, tiles[1].y);
  await device.waitFor("Close");
  await sleep(1500);
  const middle = { left: 0, top: Math.round(height * 0.3), width, height: Math.round(height * 0.4) };
  const doubleTap = () => device.shell(`input tap ${x} ${height / 2} & sleep 0.09; input tap ${x} ${height / 2}; wait`);
  const fitted = await patch(await device.screenshot(), middle);
  await doubleTap();
  await sleep(1200);
  const zoomed = await patch(await shot("16-double-tap-zoom"), middle);
  assert(difference(fitted, zoomed) > 4, "A double tap didn't zoom.");
  await doubleTap();
  await sleep(1200);
  const canPinch = Boolean(await device.touchScreen());
  if (canPinch) {
    await device.pinch(x, height / 2, 180, 750);
    await sleep(1200);
    assert(difference(fitted, await patch(await shot("17-pinch-zoom"), middle)) > 4, "A pinch didn't zoom.");
    await device.pinch(x, height / 2, 750, 150);
    await sleep(1200);
  }
  await measure(`viewer gestures (${canPinch ? "pinch, " : ""}double tap, pan, swipe)`, async () => {
    for (let i = 0; i < 2; i++) {
      await doubleTap();
      await sleep(700);
      await device.swipe(x, height * 0.5, x * 0.4, height * 0.4, 300);
      await device.swipe(x * 0.5, height * 0.45, x * 1.5, height * 0.55, 300);
      await doubleTap();
      await sleep(700);
      if (canPinch) {
        await device.pinch(x, height / 2, 180, 750);
        await sleep(600);
        await device.pinch(x, height / 2, 750, 150);
        await sleep(700);
      }
    }
    for (const [from, to] of [
      [0.85, 0.15],
      [0.85, 0.15],
      [0.15, 0.85],
    ]) {
      await device.swipe(width * from, height / 2, width * to, height / 2, 200);
      await sleep(600);
    }
    await device.swipe(x, height * 0.4, x, height * 0.85, 250);
    await sleep(900);
  });
  assert(matching(await device.nodes(), "Close").length === 0, "A swipe down didn't close the viewer.");

  let columns = "";
  if (canPinch) {
    const across = async () => Math.round(width / clearTiles(await device.nodes())[0].width);
    const was = await across();
    await measure("pinch the grid to more columns", async () => {
      await device.pinch(x, height / 2, 800, 350);
      await sleep(1500);
    });
    const more = await across();
    assert(more > was, `A pinch didn't add columns (${was} → ${more}).`);
    await shot("18-grid-pinched");
    // A long spread may step through more than one column count, so only the direction is asserted.
    await device.pinch(x, height / 2, 300, 800);
    await sleep(1500);
    const fewer = await across();
    assert(fewer < more, `A spread didn't remove columns (${more} → ${fewer}).`);
    await shot("19-grid-spread");

    // Fingers one above the other move the way a scroll does, and must still resize the grid.
    await device.pinch(x, height / 2, 900, 300, { vertical: true });
    await sleep(1500);
    const upright = await across();
    assert(upright > fewer, `A vertical pinch scrolled instead of adding columns (${fewer} → ${upright}).`);

    const drawn = async (name) => {
      await sleep(1500);
      const shown = await photoTiles();
      assert(shown.length > 0, `The grid is blank ${name.replaceAll("-", " ")}.`);
      const png = await shot(name);
      await assertPictures(png, shown);
      await assertOwnPictures(png, shown);
    };
    await device.pinch(x, height / 2, 300, 900, { vertical: true });
    await drawn("20-after-spreading");
    // One after another, none given time to settle.
    for (const [from, to] of [
      [900, 300],
      [300, 900],
      [900, 300],
      [300, 900],
    ]) {
      await device.pinch(x, height / 2, from, to, { vertical: true, steps: 8 });
    }
    await drawn("21-after-quick-pinches");
    // At the end of the list, where there is least room to put the new layout.
    await device.pinch(x, height / 2, 900, 300);
    await sleep(800);
    for (let i = 0; i < 8; i++) await device.swipe(x, height * 0.8, x, height * 0.2, 80);
    await sleep(1200);
    await device.pinch(x, height * 0.7, 300, 900, { vertical: true });
    await drawn("22-spread-at-the-end");
    // The toolbar, at the top of the album, moves the grid the way a pinch does.
    for (let i = 0; i < 8; i++) await device.swipe(x, height * 0.2, x, height * 0.8, 80);
    await sleep(1200);
    await device.tapOn("5 across");
    await drawn("23-chosen-from-the-toolbar");
    const chosen = await across();
    assert(chosen === 5, `Choosing 5 across in the toolbar left ${chosen}.`);
    columns = `; grid ${was} → ${more} → ${fewer} → ${upright} (vertical) columns, never blank or showing the wrong picture`;
  }

  await assertAlive(pid);
  return `${frameResults.length} scenarios; viewer starts ${latency["tap to first frame ms"]} ms after the tap${canPinch ? columns : "; pinch skipped (no root)"}`;
}

async function noCrashes() {
  const { faults, log: everything } = await device.faults();
  await writeFile(join(artifacts, "logcat.txt"), everything);
  assert(faults.length === 0, `${faults.length} crashes, ANRs or errors, the first: ${faults[0]}`);
  return "No crash, ANR or JavaScript error in logcat for the whole run";
}

const cleanups = [];
async function cleanUp() {
  for (const step of cleanups.splice(0).reverse()) await step().catch((error) => console.error(`Cleaning up: ${error.message}`));
}
process.once("SIGINT", () => void cleanUp().then(() => process.exit(130)));

let setupFailed = false;
try {
  await rm(artifacts, { recursive: true, force: true });
  await mkdir(artifacts, { recursive: true });

  device = await findOrStartDevice(log);
  if (device.started) {
    cleanups.push(async () => {
      log("Shutting the emulator down");
      await device.shutdown();
    });
  }
  await device.ready();
  log(`Device ${device.serial}, ${device.width}×${device.height}`);
  if (existsSync(apk)) {
    log(`Installing ${apk}`);
    await device.adb("install", "-r", "-d", apk);
  } else {
    assert(
      (await device.shell(`pm path ${PACKAGE} || true`)).includes("package:"),
      `grabberX isn't installed and there is no APK at ${apk}. Build one: $env:GRABBERX_APK_ABI="x86_64"; npm run apk`,
    );
  }

  pc = new ThrowawayPc(artifacts, log);
  cleanups.push(async () => {
    log("Stopping the throwaway PC");
    await pc.stop();
  });
  await pc.start();
  await device.adb("reverse", `tcp:${pc.proxyPort}`, `tcp:${pc.proxyPort}`);
  cleanups.push(async () => {
    await device.shell(`am force-stop ${PACKAGE}`);
    await device.adb("reverse", "--remove", `tcp:${pc.proxyPort}`);
  });
  await device.clearLog();

  await test("Pairs with the PC", pairs);
  assert(results[0].result === "PASS", "Nothing else can run without pairing.");
  await test("Online thumbnails are the PC's 480 px ones", onlineThumbnails);
  await test("History, a run and the PC settings load from /m/api", pcRoutes);
  await test("Download screen is clear and complete (Classic)", () => downloadScreen("classic"));
  await test("No swipe back; Android's Back and the header's button slide back (Classic)", () => noSwipeBack("classic"));
  await test("Library list (Classic)", () => libraryList("classic"));
  await test("Liquid Glass and all of its settings", liquidGlass);
  await test("Library list (Liquid Glass)", () => libraryList("glass"));
  await test("Download screen is clear and complete (Liquid Glass)", () => downloadScreen("glass"));
  await test("Month label and tab bar while scrolling (Liquid Glass)", monthsAndTabBar);
  await test("No swipe back; Android's Back and the header's button slide back (Liquid Glass)", () => noSwipeBack("glass"));
  await test("Sideways touches from the left side stay with the screen (Liquid Glass)", sidewaysTouches);
  await test("Rapid open and Back leaves nothing hidden", rapidOpenClose);
  await test("Frame timing of scrolling, opening and gestures", frameTiming);
  await test("Downloads by itself while the PC is away, then syncs", ownDownloads);
  await test("Library list (Material 3)", async () => {
    await chooseLook("Material 3");
    return libraryList("material");
  });
  await test("No crashes or ANRs", noCrashes);
} catch (error) {
  setupFailed = true;
  console.error(`\n${error.stack}`);
} finally {
  await cleanUp();
}

if (frameResults.length > 0) {
  console.log("\nFrame timing (dumpsys gfxinfo; an emulator's numbers compare runs, not phones)");
  console.table(frameResults);
}
if (latency) console.table([latency]);
console.log("\nEnd to end");
console.table(results);
await writeFile(join(artifacts, "report.json"), JSON.stringify({ results, frames: frameResults, latency }, null, 2));
const failed = results.filter((r) => r.result === "FAIL").length;
console.log(failed || setupFailed ? `${failed} of ${results.length} tests failed.` : `All ${results.length} tests passed.`);
console.log(`Screenshots and logs: ${artifacts}`);
process.exit(failed || setupFailed ? 1 : 0);
