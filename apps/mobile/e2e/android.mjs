/**
 * The installed app on an Android emulator against a throwaway PC: `npm run test:e2e`. See README.md, "Check it".
 *
 * The tests run in order and share the app's state (pairing first, then Classic, then Liquid Glass). Screenshots, the
 * phone's requests, the PC server's output and report.json land in e2e/.artifacts.
 */
import "./load-app.mjs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { matching, PACKAGE, sleep } from "./lib/device.mjs";
import { ACCOUNTS } from "./lib/pc.mjs";
import { ARTIFACTS as artifacts, card, cleanUp, enterText, openSession, pair, startUnpaired, TILE } from "./lib/session.mjs";

const sharp = createRequire(new URL("../../desktop/package.json", import.meta.url))("sharp");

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

/** How often a test that failed is tried again: 0 here, 1 on GitHub, whose emulator is slower. The report names what passed only then. */
const RETRIES = Number(process.env.E2E_RETRIES ?? 0);

/** Set where the emulator has no graphics card: what depends on when a frame comes says nothing there. */
const SLOW = process.env.E2E_SLOW === "1";
const TIMED = /^(Rapid open|Frame timing)/;

async function test(name, body) {
  if (!wanted(name)) return;
  if (SLOW && TIMED.test(name)) {
    results.push({ test: name, result: "SKIP", seconds: 0, detail: "Needs an emulator as fast as a phone. Run it on the PC: npm run test:e2e" });
    return;
  }
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  const problems = [];
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    console.log(`\n▶ ${name}${attempt > 0 ? " (again)" : ""}`);
    try {
      // In a full run an earlier test has chosen it.
      if (only.length > 0 && name.endsWith("(Liquid Glass)")) await chooseLook("Liquid Glass");
      const detail = (await body()) ?? "";
      const again = problems.length > 0 ? `On another try, after: ${problems.join("; ")}. ` : "";
      results.push({ test: name, result: "PASS", seconds: seconds(), detail: `${again}${detail}` });
      console.log(`  ✓ ${again}${detail}`);
      return;
    } catch (error) {
      problems.push(error.message);
      console.log(`  ✗ ${error.message}`);
      await device.screenshot(join(artifacts, `failed-${results.length + 1}${attempt > 0 ? `-${attempt + 1}` : ""}.png`)).catch(() => {});
    }
  }
  results.push({ test: name, result: "FAIL", seconds: seconds(), detail: problems.at(-1) });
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
const coversOf = (nodes) => ACCOUNTS.map(({ name }) => matching(nodes, card(name))[0]).filter(Boolean);
const photoTiles = async () => clearTiles(await device.nodes()).filter((tile) => tile.desc.startsWith("Photo"));
const assertAlive = async (pid, message = "The app crashed or restarted.") => assert((await device.pid()) === pid, message);

async function assertNoFaults() {
  const { faults } = await device.faults();
  assert(faults.length === 0, `The log has errors: ${faults[0]}`);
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
  await startUnpaired(device);
  await pair(device, pc);
  const png = await shot("01-library");
  const covers = coversOf(await device.nodes());
  assert(covers.length === ACCOUNTS.length, "Not every account is in the library.");
  await assertCovers(png, covers);
  return `Paired; ${covers.length} accounts with covers`;
}

async function onlineThumbnails() {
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
  await device.openSettings("Downloads");
  // This phone may only look at them, so they are on a page of their own.
  const page = await device.scrollTo("PC settings, View only");
  await device.tap(page.x, page.y);
  await device.waitFor("Runs at the same time", 30_000);
  await device.waitFor("Media");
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
  await device.openSettings("General");
  const choice = await device.scrollTo(label);
  await device.tap(choice.x, choice.y);
  await sleep(1500);
}

/** Chooses one account of the list, from its menu. */
async function chooseInList(account) {
  await device.tapOn("Library options");
  await device.tapOn("Select accounts");
  await device.tapOn(new RegExp(`^${account}, `));
  await device.waitFor("1 selected");
}

/** The Library as a list: its tools, a menu, and the bar that takes the tab bar's place while accounts are chosen. */
async function libraryList(look) {
  await openApp();
  const pid = await device.pid();
  await device.tapOn("List");
  try {
    await device.waitFor(/^aurora, /);
    await sleep(1200);
    await shot(`list-${look}`);
    let nodes = await device.nodes();
    for (const label of ["Settings", "Library options", /^Updates/]) {
      const button = matching(nodes, label)[0];
      assert(button, `${label} isn't on screen.`);
      assert(Math.abs(button.width - button.height) <= 1, `${label} is ${button.width} by ${button.height} px, not a square.`);
    }
    assertCleanText(nodes, `${look}, the list`);

    await device.tapOn("Library options");
    await device.waitFor(/^Sort accounts$/i);
    await sleep(900);
    await shot(`list-${look}-sort`);
    await device.back();
    await sleep(900);

    await chooseInList("aurora");
    await sleep(700);
    await shot(`list-${look}-selected`);
    nodes = await device.nodes();
    assert(matching(nodes, "Update 1 selected account").length === 1, "The chosen account can't be updated.");
    assert(matching(nodes, "Cancel selection").length === 1, "The selection can't be cancelled.");
    assert(tabsShown(nodes).length === 0, `The tab bar is still there while choosing: ${tabsShown(nodes)}`);
    await device.back();
    await sleep(900);
    nodes = await device.nodes();
    assert(matching(nodes, "1 selected").length === 0, "Back didn't clear the selection.");
    assert(tabsShown(nodes).length === 4, "The tab bar didn't come back.");
  } finally {
    await device.tapOn("Grid").catch(() => {});
    // The app writes it down in a moment. Restarted before that, it comes back as a list, and every later test looks for the grid.
    await sleep(1500);
  }
  await assertAlive(pid);
  return `${look}: round buttons are square, the sort menu opens, choosing shows its bar and Back clears it`;
}

const OFF_TITLE = "Downloads are off for this phone";
const CROWD = 120;
const FINISHED_RUN = /^aurora, Done$/;
const pageTitle = (nodes) => nodes.find((node) => node.text === "Download" && node.y < device.height * 0.3);
/** The top of the tab bar's labels, which is where nothing of the page may reach at rest. */
const tabsTop = (nodes) => Math.min(...TABS.flatMap((label) => matching(nodes, label).filter((node) => node.y > device.height * 0.85).map((node) => node.top)));

/** A glass lens draws the chosen option's label again, sharp, exactly over the one it bends: one label, not two. */
const sameLabel = (a, b) =>
  a.text === b.text && Math.abs(a.left - b.left) <= 2 && Math.abs(a.top - b.top) <= 2 && Math.abs(a.right - b.right) <= 2 && Math.abs(a.bottom - b.bottom) <= 2;

/** Text drawn over other text, or past the screen's edge. The keyboard's keys are off the screen's own tree, so it must be closed. */
function textProblems(nodes) {
  // A page longer than the screen goes on behind the tab bar, so the tabs' own words don't count.
  const texts = nodes.filter((node) => node.text && node.width > 0 && node.height > 0 && node.bottom > 0 && node.top < device.height && !([...TABS, "Search"].includes(node.text) && node.y > device.height * 0.85));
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
  await device.waitFor(/^(Account|Page URL)$/);
}

/** The title is drawn in full ink. */
async function assertTitle(png, nodes, what) {
  const title = pageTitle(nodes);
  assert(title, `${what}: the title isn't on screen.`);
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
  const clear = matching(nodes, "Clear the form")[0];
  const statusBar = Math.round(clear.top - 4 * device.density);
  for (let i = 0; i < 8 && !(pageTitle(nodes)?.top < statusBar - 4 * device.density); i++) {
    await device.swipe(x, device.height * 0.58, x, device.height * 0.48, 800);
    await sleep(500);
    nodes = await device.nodes();
  }
  const title = pageTitle(nodes);
  assert(title && title.top < statusBar - 4 * device.density, `${name}: the page didn't scroll its title up to the status bar.`);
  const png = await shot(`download-${look}-${name}`);
  // Away from the clock and the icons. What went up there must be gone, or out of focus where the look blurs it (TopEdge in
  // ui/screen.tsx): no edge as sharp as a letter's, which even under the wash of paper is over 40 of 255.
  const strip = { left: Math.round(device.width * 0.28), top: 2, width: Math.round(device.width * 0.17), height: Math.max(4, statusBar - 6) };
  const grey = await sharp(png).extract(strip).greyscale().raw().toBuffer();
  const sharpest = grey.reduce((most, value, i) => (i % strip.width < 2 ? most : Math.max(most, Math.abs(value - grey[i - 2]))), 0);
  assert(sharpest <= 12, `${name}: the title can still be read behind the status bar (its sharpest edge is ${sharpest} of 255).`);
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
  assert(download.bottom < tabsTop(nodes), `${what}: the buttons are too close to the tab bar (${download.bottom} against ${tabsTop(nodes)}).`);
  assert(!preview.enabled && !download.enabled, `${what}: the buttons are on with nothing entered.`);
  assertCleanText(nodes, what);

  if (deep) {
    await enterText(device, "Account", "kitaro_cos");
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

const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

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
        await device.openSettings();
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

/**
 * Where the time of a change of tabs goes, in the slowest frame after each press: `mount` is React Native taking the new views in,
 * with the screens Android attaches and detaches, `layout` measures them and `record` walks them for drawing. No graphics card is in it.
 */
async function tabTiming() {
  const nodes = await device.nodes();
  const spots = TABS.slice(0, 2).map((name) => matching(nodes, name).sort((a, b) => b.y - a.y)[0]);
  for (const spot of [...spots].reverse()) {
    await device.tap(spot.x, spot.y);
    await sleep(3000);
  }
  const rows = [];
  for (let turn = 0; turn < 24; turn++) {
    const spot = spots[(turn + 1) % 2];
    await device.shell(`dumpsys gfxinfo ${PACKAGE} reset`);
    const before = Number((await device.shell(`cat /proc/uptime; input tap ${Math.round(spot.x)} ${Math.round(spot.y)}`)).split(/\s/)[0]) * 1000;
    await sleep(1000);
    const dump = await device.shell(`dumpsys gfxinfo ${PACKAGE} framestats`);
    let columns = null;
    const frames = [];
    for (const line of dump.split(/\r?\n/)) {
      if (line.startsWith("Flags,")) columns = line.split(",");
      else if (columns && /^\d+,[-\d,]+$/.test(line)) {
        const values = line.split(",").map(Number);
        const at = (name) => values[columns.indexOf(name)] / 1e6;
        const spent = { mount: at("PerformTraversalsStart") - at("HandleInputStart"), layout: at("DrawStart") - at("PerformTraversalsStart"), record: at("SyncQueued") - at("DrawStart") };
        frames.push({ to: TABS[(turn + 1) % 2], after: at("HandleInputStart") - before, ...spent, all: spent.mount + spent.layout + spent.record });
      }
    }
    const slowest = frames.sort((a, b) => b.all - a.all)[0];
    if (slowest) rows.push(Object.fromEntries(Object.entries(slowest).map(([key, value]) => [key, typeof value === "number" ? Math.round(value * 10) / 10 : value])));
  }
  console.table(rows);
  assert(rows.length >= 12, "The change of tabs couldn't be timed.");
  const median = (key) => rows.map((row) => row[key]).sort((a, b) => a - b)[rows.length >> 1];
  return ["after", "mount", "layout", "record", "all"].map((key) => `${key} ${median(key)} ms`).join(", ");
}

/** Grid and List pressed in turn from the first moment there is something to press. The taps are blind: to look takes longer than the app needs to settle. */
async function quickSwitch() {
  await openApp();
  const nodes = await device.nodes();
  const [list, grid] = ["List", "Grid"].map((name) => matching(nodes, name)[0]);
  assert(list && grid, "The Library has no Grid and List to press.");
  try {
    for (let start = 0; start < 4; start++) {
      await device.relaunch();
      const pid = await device.pid();
      await device.shell(`for i in $(seq 14); do input tap ${list.x} ${list.y}; sleep 0.3; input tap ${grid.x} ${grid.y}; sleep 0.3; done`);
      await assertAlive(pid, `The app crashed or restarted on start ${start + 1}.`);
      await assertNoFaults();
    }
    await device.waitFor(card("aurora"), 40_000);
  } finally {
    await device.tapOn("Grid").catch(() => {});
    await sleep(1500);
  }
  return "4 starts, 28 presses in each, and the app went on";
}

/** What was changed to answers to a finger: a covered view or tab lies in the same place, and must not take the tap. */
async function tapsAfterChanges() {
  await openApp();
  for (const name of ["List", "Grid", "List"]) {
    await device.tapOn(name);
    await sleep(1500);
  }
  await chooseInList("aurora");
  await device.back();
  await sleep(1000);
  await device.tapOn("Grid");
  await sleep(1500);
  await device.tapOn(card("harbor"));
  await device.waitFor(TILE);
  await device.back();
  await sleep(1500);
  await device.tapOn("History");
  await device.tapOn("Library");
  await sleep(1500);
  await device.tapOn("History");
  await device.tapOn(FINISHED_RUN);
  await device.waitFor("Run options");
  await device.back();
  await sleep(1000);
  await device.tapOn("Library");
  await sleep(1500);
  await device.tapOn(card("aurora"));
  await device.waitFor(TILE);
  return "The list, the grid, History and the Library again answered";
}

/** What the app costs with nothing touched, and in a scroll: views, memory, the busiest threads. */
async function burden(pid) {
  const ticks = async () => {
    const out = await device.shell(`for t in /proc/${pid}/task/*/stat; do cat $t 2>/dev/null; done`);
    return new Map(
      out.split(/\r?\n/).filter(Boolean).map((line) => {
        const [, id, name, rest] = /^(\d+) \((.*)\) (.*)$/.exec(line);
        const values = rest.split(" ");
        return [id, { name, ticks: Number(values[11]) + Number(values[12]) }];
      }),
    );
  };
  await sleep(6000);
  await device.resetFrames();
  const before = await ticks();
  await sleep(6000);
  const after = await ticks();
  const idle = (await device.frames()).frames;
  const busy = [...after].map(([id, { name, ticks: now }]) => ({ name, spent: now - (before.get(id)?.ticks ?? 0) })).sort((a, b) => b.spent - a.spent).slice(0, 4);
  const memory = await device.shell(`dumpsys meminfo ${PACKAGE}`);
  const number = (pattern) => Number(pattern.exec(memory)?.[1] ?? Number.NaN);
  const x = device.width / 2;
  await device.resetFrames();
  for (const [from, to] of [[0.75, 0.3], [0.3, 0.75], [0.75, 0.3], [0.3, 0.75]]) await device.swipe(x, device.height * from, x, device.height * to, 1500);
  const { each } = await device.frames();
  const median = (key) => Math.round((each.map((frame) => frame[key]).sort((a, b) => a - b)[each.length >> 1] ?? Number.NaN) * 10) / 10;
  return {
    idleFrames: idle,
    views: number(/\bViews:\s+(\d+)/),
    memoryMB: Math.round(number(/TOTAL PSS:\s+(\d+)/) / 1024),
    record: median("record"),
    sync: median("sync"),
    threads: busy.map(({ name, spent }) => `${name} ${spent}`).join(", "),
  };
}

/** Whether going round the tabs and views leaves anything behind that costs a frame. The same places are visited before the first look. */
async function wear() {
  await openApp();
  const pid = await device.pid();
  const nodes = await device.nodes();
  const spot = (name) => matching(nodes, name).sort((a, b) => b.y - a.y)[0];
  const stops = [...TABS.slice(1), "Library", "List", "Grid"].map(spot);
  assert(stops.every(Boolean), "Not every place to press is on the screen.");
  const round = async (times, pause) => {
    const taps = stops.map(({ x, y }) => `input tap ${x} ${y}; sleep ${pause}`).join("; ");
    for (let i = 0; i < times; i++) await device.shell(taps);
  };
  await round(2, 1.5);
  const rows = [{ after: "2 rounds", ...(await burden(pid)) }];
  for (const more of [5, 5]) {
    await round(more, 0.3);
    rows.push({ after: `${more} quick rounds more`, ...(await burden(pid)) });
  }
  await assertAlive(pid);
  console.table(rows);
  const [first, , last] = rows;
  const told = rows.map(({ idleFrames, views, record, sync }) => `${idleFrames} idle frames, ${views} views, record ${record}, sync ${sync}`).join(" → ");
  assert(last.views <= first.views * 1.25, `Views pile up: ${told}`);
  assert(last.idleFrames <= first.idleFrames + 20, `Something keeps moving with nothing touched: ${told}`);
  return told;
}

/** What a frame of a scroll through a long Library costs beside the drawing itself: glass that records the whole page shows here. */
async function scrollCost() {
  await pc.addAccounts(CROWD);
  await device.relaunch();
  await device.waitFor(/^crowd_/, 60_000);
  const rows = [];
  for (const view of ["Grid", "List"]) {
    await device.tapOn(view);
    await sleep(4000);
    const x = Math.round(device.width / 2);
    await device.swipe(x, device.height * 0.75, x, device.height * 0.3, 1500);
    await sleep(3000);
    await device.resetFrames();
    for (const [from, to] of [[0.75, 0.3], [0.3, 0.75], [0.75, 0.3]]) await device.swipe(x, device.height * from, x, device.height * to, SLOW ? 15_000 : 1500);
    const { each } = await device.frames();
    const median = (key) => each.map((frame) => frame[key]).sort((a, b) => a - b)[each.length >> 1];
    rows.push({ view, frames: each.length, record: median("record"), sync: median("sync") });
    await shot(`scroll-cost-${view.toLowerCase()}`);
  }
  await device.tapOn("Grid");
  await sleep(1500);
  console.table(rows);
  assert(rows.every((row) => row.frames >= 8), "Too few frames to say anything.");
  return rows.map((row) => `${row.view}: record ${row.record.toFixed(1)} ms, sync ${row.sync.toFixed(1)} ms of ${row.frames} frames`).join("; ");
}

async function noCrashes() {
  const { faults, log: everything } = await device.faults();
  await writeFile(join(artifacts, "logcat.txt"), everything);
  assert(faults.length === 0, `${faults.length} crashes, ANRs or errors, the first: ${faults[0]}`);
  return "No crash, ANR or JavaScript error in logcat for the whole run";
}

let setupError = null;
try {
  ({ device, pc } = await openSession());

  await test("Pairs with the PC", pairs);
  assert(results[0].result === "PASS", "Nothing else can run without pairing.");
  await test("Online thumbnails are the PC's 480 px ones", onlineThumbnails);
  await test("History, a run and the PC settings load from /m/api", pcRoutes);
  await test("Download screen is clear and complete (Classic)", () => downloadScreen("classic"));
  await test("No swipe back; Android's Back and the header's button slide back (Classic)", () => noSwipeBack("classic"));
  await test("Timing of the tabs", tabTiming);
  await test("Quick changes of Grid and List from the start", quickSwitch);
  await test("Taps after a change of view and of tab", tapsAfterChanges);
  await test("Going round the tabs leaves nothing behind (Classic)", wear);
  await test("Library list (Classic)", () => libraryList("classic"));
  await test("Library list (Liquid Glass)", async () => {
    await chooseLook("Liquid Glass");
    return libraryList("glass");
  });
  await test("Download screen is clear and complete (Liquid Glass)", () => downloadScreen("glass"));
  await test("No swipe back; Android's Back and the header's button slide back (Liquid Glass)", () => noSwipeBack("glass"));
  await test("Rapid open and Back leaves nothing hidden", rapidOpenClose);
  await test("Frame timing of scrolling, opening and gestures", frameTiming);
  await test("Library list (Material 3 Expressive)", async () => {
    await chooseLook("Material 3 Expressive");
    return libraryList("material");
  });
  await test("Going round the tabs leaves nothing behind (Liquid Glass)", async () => {
    await chooseLook("Liquid Glass");
    return wear();
  });
  await test("Cost of a scroll through the Library (Liquid Glass)", async () => {
    await chooseLook("Liquid Glass");
    return scrollCost();
  });
  await test("No crashes or ANRs", noCrashes);
} catch (error) {
  setupError = error;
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
await writeFile(join(artifacts, "report.json"), JSON.stringify({ results, frames: frameResults, latency, ...(setupError ? { error: setupError.message } : {}) }, null, 2));
const failed = results.filter((r) => r.result === "FAIL").length;
console.log(failed || setupError ? `${failed} of ${results.length} tests failed.` : `All ${results.filter((r) => r.result === "PASS").length} tests passed${results.some((r) => r.result === "SKIP") ? ", some left out" : ""}.`);
console.log(`Screenshots and logs: ${artifacts}`);
process.exit(failed || setupError ? 1 : 0);
