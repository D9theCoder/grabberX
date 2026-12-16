// Screenshots of every look, for judging by eye: `E2E_FAVORITES=1 node e2e/tour.mjs`. Nothing is asserted but a crash.
import "./load-app.mjs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findOrStartDevice, matching, PACKAGE, sleep } from "./lib/device.mjs";
import { ThrowawayPc } from "./lib/pc.mjs";

const out = fileURLToPath(new URL(".artifacts/tour/", import.meta.url));
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const log = (text) => console.log(`  ${text}`);
const device = await findOrStartDevice(log);
await device.ready();
await device.adb("install", "-r", "-d", fileURLToPath(new URL("../dist/grabberX-x86_64.apk", import.meta.url)));
const pc = new ThrowawayPc(fileURLToPath(new URL(".artifacts/", import.meta.url)), log);
const card = /^aurora, \d+ files?$/;
const TILE = /^Photo \d+_\d+\./;

const step = async (name, body) => {
  try {
    await body();
  } catch (error) {
    console.log(`✗ ${name}: ${error.message.slice(0, 400)}`);
    await device.screenshot(join(out, `${name}-FAILED.png`)).catch(() => {});
  }
};
const shot = async (name) => {
  await sleep(700);
  await device.screenshot(join(out, `${name}.png`));
};
const home = async () => {
  await device.relaunch();
  await device.waitFor(/^(Settings)$/, 40_000);
  await sleep(1200);
};
/** The middle of the screen's upper half: shows the bars again over a video that plays. */
const poke = () => device.tap(device.width / 2, device.height * 0.4);

try {
  await pc.start();
  await device.adb("reverse", `tcp:${pc.proxyPort}`, `tcp:${pc.proxyPort}`);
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
  await device.waitFor(card, 60_000);
  await pc.allowDownloads(true).catch(() => {});

  for (const [look, label] of [["glass", "Liquid Glass"], ["classic", "Classic"], ["material", "Material 3"]].filter(([look]) => !process.env.E2E_LOOK || look === process.env.E2E_LOOK)) {
    await step(`${look}-choose`, async () => {
      await home();
      await device.tapOn("Settings");
      await device.tapOn("General");
      const choice = await device.scrollTo(label);
      await device.tap(choice.x, choice.y);
      await sleep(1500);
    });
    for (const dark of [false, true]) {
      const tag = `${look}-${dark ? "dark" : "light"}`;
      await device.nightMode(dark ? "yes" : "no");
      await sleep(1200);
      await step(`${tag}-library`, async () => {
        await home();
        await shot(`${tag}-01-library-grid`);
        await device.tapOn("Library options");
        await shot(`${tag}-02-library-menu`);
        await device.back();
        await sleep(600);
        await device.tapOn("List");
        await sleep(1500);
        await shot(`${tag}-03-library-list`);
        await device.tapOn(/^Select aurora|^aurora, not selected|^Select all/).catch(() => {});
        await shot(`${tag}-04-library-list-selected`);
        await home();
        await device.tapOn("Grid").catch(() => {});
      });
      await step(`${tag}-favorites`, async () => {
        await home();
        await device.tapOn("Favorites");
        await sleep(2500);
        await shot(`${tag}-05-favorites`);
        await device.drag(0.5);
        await shot(`${tag}-06-favorites-scrolled`);
        await device.tapOn(/options$/i);
        await shot(`${tag}-07-favorites-menu`);
        await device.back();
        await sleep(500);
        await device.tapOn("Select");
        await sleep(500);
        const tile = matching(await device.nodes(), TILE)[0];
        if (tile) await device.tap(tile.x, tile.y);
        await shot(`${tag}-08-favorites-select`);
      });
      await step(`${tag}-album`, async () => {
        await home();
        await device.tapOn(card);
        await device.waitFor(TILE);
        await sleep(2000);
        await shot(`${tag}-09-album`);
        await device.tapOn("Account options");
        await shot(`${tag}-10-album-menu`);
        await device.back();
        await sleep(500);
        await device.tapOn(TILE);
        await sleep(2000);
        await shot(`${tag}-11-photo`);
        await device.tapOn("More options");
        await shot(`${tag}-12-photo-menu`);
      });
      await step(`${tag}-video`, async () => {
        await home();
        await device.tapOn(card);
        await device.waitFor(TILE);
        await device.tapOn("Videos");
        await device.tapOn(/^Video /);
        await sleep(3000);
        await shot(`${tag}-13-video`);
        await device.tapOn("More options").catch(() => {});
        await shot(`${tag}-14-video-menu`);
        await device.back();
        await sleep(500);
        await device.tapOn(/^(Playback speed|Speed)/).catch((error) => log(error.message.slice(0, 500)));
        await shot(`${tag}-15-video-speed`);
        await poke();
        await device.tapOn(/full ?screen/i).catch((error) => log(error.message.slice(0, 500)));
        await sleep(1500);
        await shot(`${tag}-16-video-full-screen`);
        await device.tapOn("More options");
        await shot(`${tag}-16b-full-screen-menu`);
        await device.back();
        await device.back();
      });
      await step(`${tag}-download`, async () => {
        await home();
        await device.tapOn("Download");
        await sleep(1500);
        await shot(`${tag}-17-download`);
        await device.tapOn(/^Options/);
        await sleep(600);
        await device.drag(0.4);
        await shot(`${tag}-18-download-options`);
      });
      await step(`${tag}-history`, async () => {
        await home();
        await device.tapOn("History");
        await sleep(1500);
        await shot(`${tag}-19-history`);
        await device.tapOn(/^aurora, Done$/);
        await sleep(1500);
        await shot(`${tag}-20-run`);
      });
      await step(`${tag}-settings`, async () => {
        await home();
        await device.tapOn("Settings");
        for (const [at, tab] of ["General", "Downloads", "Motion", "Phone"].entries()) {
          await device.tapOn(tab);
          await sleep(1200);
          await shot(`${tag}-2${at + 1}-settings-${tab.toLowerCase()}`);
        }
        await device.tapOn(/^Unpair/).catch(async () => {
          const node = await device.scrollTo(/^Unpair/);
          await device.tap(node.x, node.y);
        });
        await shot(`${tag}-25-question`);
        await device.back();
      });
    }
  }
  await device.nightMode("auto");
  const { faults } = await device.faults();
  console.log(faults.length ? `Faults:\n${faults.slice(0, 10).join("\n")}` : "No faults in the log.");
} finally {
  await pc.stop();
}
process.exit(0);
