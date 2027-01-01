/**
 * Pictures of every page of grabberX Test on the person's own phone, in about a minute and a half a look: `npm run snap -w apps/mobile -- glass album
 * viewer`, while `npm run phone` runs. Looks (classic, glass, material), parts (below) and addresses (/storage-kept) each narrow it; none means all.
 * They land in .artifacts/snap: <look>/<page>.jpg, and a sheet of each part, <look>-<part>.jpg.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findPhone } from "./lib/own-phone.mjs";

await findPhone();
const { findOrStartDevice, sleep } = await import("./lib/device.mjs");
const { openLive, sheet } = await import("./lib/live.mjs");

const LOOKS = ["classic", "glass", "material"];
const AURORA = /^aurora,.* files?\b/;
const PHOTO = /^Photo \d/;
const VIDEO = /^Video \d/;

const PARTS = {
  async library({ look, live, shot, down, back }) {
    await shot("library");
    await live.tap("Library options");
    await shot("library-menu");
    // In the other looks this is a popup menu, where a drag chooses a row.
    if (look === "classic") {
      await down();
      await shot("library-menu-end", 500);
    }
    await back();
    await live.tap("List");
    await shot("list");
    await live.open("Library options", /^Select accounts/);
    // Until the choice is really on: a menu still coming in is reported where it began, and Back without a choice closes the app.
    await live.open(/^Select accounts/, /^Cancel( selection)?$/);
    await sleep(1200);
    await live.tap(AURORA);
    await shot("list-selected");
    await back();
    await live.tap("Grid");
    await sleep(400);
    await live.route('push("/new")');
    await shot("new", 1500);
    await live.home();
    await live.route('push("/updates")');
    await shot("updates", 1500);
    await live.home();
    await live.route('navigate("/offline")');
    await shot("offline", 1200);
    await live.home();
    await live.route('push("/duplicates")');
    await shot("duplicates", 1500);
  },
  async album({ live, shot, down, back }) {
    await live.open(AURORA, "Account options");
    await shot("album", 1500);
    await live.tap("Account options");
    await shot("album-menu");
    await back();
    await live.tap("Select");
    await sleep(700);
    await live.tap(PHOTO);
    await shot("album-select");
    await back();
    await down();
    await down();
    await shot("album-scrolled");
    await live.home();
    await live.route('push("/account/lumen")');
    await shot("album-stories", 1500);
    await live.home();
    await live.route('push({ pathname: "/update-limits", params: { name: "lumen" } })');
    await shot("update-limits", 1200);
  },
  async viewer({ live, shot, back }) {
    await live.open(AURORA, "Account options");
    await sleep(1200);
    await live.open(PHOTO, "Details");
    await shot("photo", 1300);
    await live.tap("More options");
    await shot("photo-menu");
    await back();
    await live.tap("Details");
    await shot("photo-details");
    await back();
    await back();
    await live.open("Videos", VIDEO);
    await sleep(700);
    await live.open(VIDEO, "Details");
    await shot("video", 1300);
    await live.tap("More options");
    await shot("video-menu");
    await back();
  },
  async tabs({ live, device, shot, down, back }) {
    await live.route('navigate("/favorites")');
    await shot("favorites", 1300);
    await live.tap("Download");
    await shot("download", 1800);
    // Back puts the keyboard away first. Without one it would leave the page.
    if (/mInputShown=true/.test(await device.shell("dumpsys input_method | grep mInputShown || true"))) await back();
    await live.tap(/^More options/);
    await shot("download-more");
    await down();
    await shot("download-more-end", 600);
    await back();
    await live.route('navigate("/history")');
    await shot("history", 1200);
    await live.open(/^aurora, Done/, "Log");
    await shot("run", 900);
    await live.home();
    await live.route('navigate("/search")');
    await shot("search", 1300);
    await live.route('push({ pathname: "/search/posts", params: { q: "aurora" } })');
    await shot("search-posts", 1400);
  },
  async settings({ live, shot, down, back }) {
    await live.open("Settings", "Storage");
    for (const [tab, name] of [["General", "general"], ["Downloads", "downloads"], ["Motion", "motion"], ["Phone", "phone"], ["Storage", "storage"], ["Drive", "drive"]]) {
      await live.tap(tab);
      await shot(`settings-${name}`, 1000);
      await down();
      await shot(`settings-${name}-end`, 700);
    }
    for (const page of ["advanced", "pc"]) {
      await live.route(`push("/settings/${page}")`);
      await shot(`settings-${page}`, 1400);
      await back();
    }
  },
  async inner({ live, shot }) {
    for (const page of ["offline-accounts", "phone-storage", "processed", "storage-kept", "storage-when", "waiting", "pair-again"]) {
      await live.route(`push("/${page}")`);
      await shot(page, 1300);
      await live.home();
    }
  },
};

const words = process.argv.slice(2);
const unknown = words.find((word) => !LOOKS.includes(word) && !Object.hasOwn(PARTS, word) && !word.startsWith("/"));
if (unknown) throw new Error(`"${unknown}" is no look (${LOOKS.join(", ")}), part (${Object.keys(PARTS).join(", ")}) or address in the app such as /storage-kept.`);
const chosen = (all) => all.filter((name) => words.includes(name));
const looks = chosen(LOOKS).length > 0 ? chosen(LOOKS) : LOOKS;
const addresses = words.filter((word) => word.startsWith("/"));
const parts = chosen(Object.keys(PARTS)).length > 0 || addresses.length > 0 ? chosen(Object.keys(PARTS)) : Object.keys(PARTS);

const folder = fileURLToPath(new URL("./.artifacts/snap/", import.meta.url));
const device = await findOrStartDevice(console.log);
await device.ready();
const live = await openLive(device);
const back = async () => {
  await device.back();
  await sleep(650);
};
const down = () => device.drag(0.36, 300);

let failed = 0;
for (const look of looks) {
  const started = Date.now();
  await mkdir(join(folder, look), { recursive: true });
  await live.home();
  await live.setLook(look);
  await sleep(700);
  const run = async (name, body) => {
    const files = [];
    const shot = async (page, settle = 900) => {
      await sleep(settle);
      const file = join(folder, look, `${page}.jpg`);
      await live.picture(file);
      files.push(file);
    };
    try {
      await live.home();
      await body({ look, live, device, shot, down, back });
    } catch (error) {
      failed++;
      console.log(`  ✗ ${look} ${name}: ${error.message}`);
      await shot(`failed-${name}`, 0).catch(() => {});
    }
    if (files.length > 0) await sheet(files, join(folder, `${look}-${name}.jpg`));
    return files.length;
  };
  let count = 0;
  for (const part of parts) count += await run(part, PARTS[part]);
  if (addresses.length > 0) {
    count += await run("addresses", async ({ shot }) => {
      for (const address of addresses) {
        await live.route(`push(${JSON.stringify(address)})`);
        await shot(address.replace(/^\//, "").replace(/[^\w-]+/g, "_"), 1400);
        await live.home();
      }
    });
  }
  console.log(`  ${look}: ${count} pictures in ${Math.round((Date.now() - started) / 1000)} s`);
}
console.log(`  In ${folder}`);
process.exit(failed > 0 ? 1 : 0);
