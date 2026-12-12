/**
 * Times what the phone app runs on every frame, scroll event or tap. Needs only Node 22.15 or later, no phone:
 * `npm run bench`. The budgets are far above what a PC takes, so a failure means a path got slower by an order of
 * magnitude, not that this machine was busy.
 */
import { app } from "./load-app.mjs";

const { flightFrame, flightLayout, holdAway, isAway, watchAway } = await app("ui/flight-store");
const { monthAt, rowTops } = await app("core/selection");
const { tabScroll } = await app("core/look");
const { clampPan, pinchStep } = await app("gallery/zoom");
const { accountView, albumCards, COLUMN_CHOICES, gridRows } = await app("core/library");
const { between, levelAt, morphScene, pinnedOffset, shapeOf, tileSize } = await app("core/grid-geometry");

const FRAME_BUDGET_MS = 0.01;
const results = [];
// Keeps the engine from dropping work whose result nobody reads.
let sink = 0;

function check(name, measured, budget, pass) {
  results.push({ check: name, measured, budget, result: pass ? "PASS" : "FAIL" });
}

const at = (sorted, fraction) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];

/** Milliseconds per call, as the median and the slowest 5% of 40 batches. */
function perCall(run, batch = 20_000, batches = 40) {
  let n = 0;
  for (let i = 0; i < batch * 3; i++) run(n++);
  const times = [];
  for (let b = 0; b < batches; b++) {
    const start = performance.now();
    for (let i = 0; i < batch; i++) run(n++);
    times.push((performance.now() - start) / batch);
  }
  times.sort((a, b) => a - b);
  return { median: at(times, 0.5), p95: at(times, 0.95) };
}

const micro = (ms) => `${(ms * 1000).toFixed(3)} µs`;

function hotPath(name, run) {
  const { median, p95 } = perCall(run);
  check(name, `${micro(median)} (p95 ${micro(p95)})`, `< ${FRAME_BUDGET_MS * 1000} µs`, p95 < FRAME_BUDGET_MS);
}

// 1. Taking one picture out of the grid wakes that tile only.
{
  const TILES = 500;
  const CHANGES = 4000;
  const keys = Array.from({ length: TILES }, (_, i) => `acct/Image/${i}.jpg`);

  let woken = 0;
  const stops = keys.map((key) =>
    watchAway(key, () => {
      woken++;
      sink += isAway(key) ? 1 : 0;
    }),
  );
  let start = performance.now();
  for (let i = 0; i < CHANGES / 2; i++) holdAway(keys[(i * 7) % TILES])();
  const targetedMs = (performance.now() - start) / CHANGES;
  for (const stop of stops) stop();

  // What it replaced: every tile listens to every change and asks whether it was the one.
  let broadcastWoken = 0;
  const everyone = keys.map((key) => () => {
    broadcastWoken++;
    sink += isAway(key) ? 1 : 0;
  });
  const publish = () => {
    for (const listener of everyone) listener();
  };
  start = performance.now();
  for (let i = 0; i < CHANGES / 2; i++) {
    const release = holdAway(keys[(i * 7) % TILES]);
    publish();
    release();
    publish();
  }
  const broadcastMs = (performance.now() - start) / CHANGES;

  const perChange = woken / CHANGES;
  const reduction = broadcastWoken / woken;
  console.log(`\nWho wakes when one picture leaves a grid of ${TILES} tiles`);
  console.table({
    "watchAway (per picture)": { "tiles woken per change": perChange, "time per change": micro(targetedMs) },
    "broadcast to every tile": { "tiles woken per change": broadcastWoken / CHANGES, "time per change": micro(broadcastMs) },
  });
  check("watchAway wakes only the tile concerned", `${perChange} per change`, "exactly 1", perChange === 1);
  check("fewer wakeups than a broadcast", `${reduction.toFixed(0)}× fewer`, "> 10×", reduction > 10);
}

// A big album: 2,000 files over 24 months, a quarter of them in posts of four.
const FILES = 2000;
const MONTHS = 24;
const snowflake = (ms) => ((BigInt(ms) - 1288834974657n) << 22n).toString();
const files = [];
for (let post = 0; files.length < FILES; post++) {
  const month = post % MONTHS;
  const id = snowflake(Date.UTC(2024, month, 1 + (post % 27), 12, 0, post % 60, post % 1000));
  for (let part = 1; part <= (post % 12 === 0 ? 4 : 1) && files.length < FILES; part++) {
    const filename = `${id}_${part}.jpg`;
    files.push({ id: `big/Image/${filename}`, account: "big", folder: "Image", filename, kind: "image", size: 400_000, mtime: 0, v: "1" });
  }
}
const listing = {
  version: "bench",
  fetchedAt: 0,
  accounts: [{ site: "x", folder: "big", layout: "byType", imageCount: FILES, videoCount: 0, totalBytes: FILES * 400_000 }],
  files,
};
// A view already built is kept until its files or favorites change, so a timing has to ask with favorites it has not
// seen.
let visit = 0;
const unseen = (list) => ({ ...list, accounts: list.accounts.map((account) => ({ ...account, favorites: [String(visit++)] })) });

const metrics = { columns: 3, tile: 136, gap: 2, monthHeight: 44 };
const view = accountView(listing, "big");
const grid = gridRows(view.sections, metrics.columns);
const tops = rowTops(grid.rows, metrics);
const contentHeight = tops.at(-1) + metrics.tile;

// 2. A picture in flight: its layout once and a transform for each of its two views, every frame.
{
  const tile = { left: 10, top: 500, width: 136, height: 136 };
  const full = { left: 0, top: 200, width: 411, height: 308 };
  const layout = flightLayout(tile, full);
  hotPath("flightLayout + 2 × flightFrame, per frame", (i) => {
    const progress = (i % 101) / 100;
    sink += flightLayout(tile, full).picture.width;
    sink += flightFrame(tile, full, layout, progress).x + flightFrame(tile, full, layout, progress).pictureScaleY;
  });
}

// 3. A scroll event: which month is at the top, and whether the tab bar should shrink.
{
  let bar = { y: 0, small: false };
  hotPath(`monthAt + tabScroll, per scroll event (${grid.rows.length} rows)`, (i) => {
    const y = (i * 97) % Math.floor(contentHeight);
    sink += monthAt(grid.rows, grid.sticky, tops, y)?.length ?? 0;
    bar = tabScroll(bar, { y, contentHeight, layoutHeight: 915 });
    sink += bar.small ? 1 : 0;
  });
}

// 4. A frame of a pinch.
{
  let zoom = { x: 0, y: 0, scale: 1 };
  hotPath("pinchStep + clampPan, per gesture frame", (i) => {
    const spread = i % 120 < 60 ? 1.02 : 1 / 1.02;
    const before = { x: i % 50, y: i % 30, count: 2 };
    const now = { x: (i + 1) % 50, y: (i + 1) % 30, count: 2 };
    zoom = pinchStep(zoom, spread, before, now);
    const kept = clampPan(zoom.x, zoom.y, zoom.scale, 1.5, 411, 915);
    sink += kept.x + kept.y;
  });
}

// A frame of a pinch that changes the columns: where along the choices it is, and one transform per tile on screen.
const frame = { header: 140, height: 915, bottom: 96 };
const sizes = COLUMN_CHOICES.map((columns) => tileSize(411, columns));
{
  const x = [0, 138, 160];
  const y = [900, 420, 210];
  hotPath("levelAt + one tile's morph, per frame", (i) => {
    const level = levelAt(sizes, sizes[1] * (0.5 + (i % 150) / 100));
    sink += between(x, level) + between(y, level) + between(sizes, level);
  });
}

// 5. Opening the big album: grouping it, cutting it into rows, and placing the rows.
{
  const timed = (name, budget, run) => {
    for (let i = 0; i < 5; i++) run();
    const times = [];
    for (let i = 0; i < 25; i++) {
      const start = performance.now();
      run();
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const median = at(times, 0.5);
    check(name, `${median.toFixed(2)} ms (p95 ${at(times, 0.95).toFixed(2)} ms)`, `< ${budget} ms`, median < budget);
  };
  timed(`accountView, ${FILES} files in ${view.sections.length} months`, 100, () => (sink += accountView(unseen(listing), "big").files.length));
  timed(`gridRows, ${grid.rowOfTile.length} tiles`, 10, () => (sink += gridRows(view.sections, 3).rows.length));
  timed(`rowTops, ${grid.rows.length} rows`, 2, () => (sink += rowTops(grid.rows, metrics).length));
  check("every file reaches the viewer", `${view.files.length} files, ${view.sections.length} months`, `${FILES}, ${MONTHS}`, view.files.length === FILES && view.sections.length === MONTHS);

  // What the second finger of a pinch waits for, once.
  const startPinch = () => {
    const shapes = COLUMN_CHOICES.map((columns) => shapeOf(view.sections, columns, 411));
    const offsets = shapes.map((shape, level) => (level === 1 ? 12_000 : pinnedOffset(shapes[1], shape, 12_000, { x: 200, y: 450 }, frame)));
    return morphScene(shapes, offsets, frame, [0, 1, 2]);
  };
  timed(`starting a pinch: ${COLUMN_CHOICES.length} grids and the tiles on screen`, 30, () => (sink += startPinch().tiles.length));
  const moving = startPinch().tiles.length;
  check("a pinch moves only what is on screen", `${moving} of ${grid.rowOfTile.length} tiles`, "< 100", moving > 0 && moving < 100);
}

// 6. A big library: opening one account or the Library tab costs what that account does, not what the library does.
{
  const ACCOUNTS = 40;
  const PER_ACCOUNT = 250;
  const make = (accounts) => {
    const all = [];
    const list = [];
    for (let a = 0; a < accounts; a++) {
      const folder = `acct${a}`;
      list.push({ site: "x", folder, layout: "byType", imageCount: PER_ACCOUNT, videoCount: 0, totalBytes: PER_ACCOUNT * 400_000 });
      for (let i = 0; i < PER_ACCOUNT; i++) {
        const filename = `${snowflake(Date.UTC(2024, i % MONTHS, 1 + (i % 27), 12, 0, i % 60, a))}_1.jpg`;
        all.push({ id: `${folder}/Image/${filename}`, account: folder, folder: "Image", filename, kind: "image", size: 400_000, mtime: 0, v: "1" });
      }
    }
    return { version: "bench", fetchedAt: 0, accounts: list, files: all };
  };
  const library = make(ACCOUNTS);
  const one = make(1);
  // A listing in which every file is new, which is what the first screen gets.
  const fresh = () => {
    visit++;
    return { ...library, files: library.files.map((file) => ({ ...file, mtime: visit })) };
  };
  const median = (run, count = 30) => {
    for (let i = 0; i < 5; i++) run();
    const times = [];
    for (let i = 0; i < count; i++) {
      const start = performance.now();
      run();
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return at(times, 0.5);
  };

  accountView(library, "acct7");
  const ofLibrary = median(() => (sink += accountView(unseen(library), "acct7").files.length));
  const alone = median(() => (sink += accountView(unseen(one), "acct0").files.length));
  const ratio = ofLibrary / alone;
  check(
    `accountView of 1 account in ${library.files.length} files over ${ACCOUNTS} accounts`,
    `${ofLibrary.toFixed(2)} ms vs ${alone.toFixed(2)} ms for ${PER_ACCOUNT} files alone (${ratio.toFixed(1)}×)`,
    "< 3× the lone account",
    ratio < 3,
  );
  const first = median(() => (sink += accountView(fresh(), "acct7").files.length), 15);
  console.log(`\nA new file list is grouped once: accountView on a new list takes ${first.toFixed(2)} ms, afterwards ${ofLibrary.toFixed(2)} ms.`);

  albumCards(library);
  const warm = median(() => (sink += albumCards(library).length));
  const cold = median(() => (sink += albumCards(fresh()).length), 10);
  check(
    `albumCards, ${ACCOUNTS} accounts, the same files again`,
    `${warm.toFixed(3)} ms vs ${cold.toFixed(2)} ms the first time (${(cold / warm).toFixed(0)}× less)`,
    "< 1 ms, 10× less than the first",
    warm < 1 && cold / warm > 10,
  );
  const favored = { ...library, accounts: library.accounts.map((account) => ({ ...account, favorites: ["1"] })) };
  const afterFavorite = median(() => (sink += albumCards(favored).length));
  check("a favorite doesn't make the covers be found again", `${afterFavorite.toFixed(3)} ms`, "< 1 ms", afterFavorite < 1);
}

console.log("\nHot paths");
console.table(results);
const failed = results.filter((result) => result.result === "FAIL");
console.log(failed.length === 0 ? `All ${results.length} checks passed.` : `${failed.length} of ${results.length} checks failed.`);
if (Number.isNaN(sink)) console.log("");
process.exit(failed.length === 0 ? 0 : 1);
