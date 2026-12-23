// What both the tests (android.mjs) and the pictures (screens.mjs) start from: the emulator with the app on it, and a
// throwaway PC it can reach.
import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findOrStartDevice, PACKAGE, sleep } from "./device.mjs";
import { ACCOUNTS, ThrowawayPc } from "./pc.mjs";

export const ARTIFACTS = fileURLToPath(new URL("../.artifacts/", import.meta.url));
/** Folders there that a run here leaves alone: the pictures of on-github.mjs and of scripts/glass. */
const OTHERS = ["github", "glass"];
const apk = process.env.E2E_APK ?? fileURLToPath(new URL("../../dist/grabberX-x86_64.apk", import.meta.url));

/** An account's card in the Library. */
export const card = (account) => new RegExp(`^${account}, \\d+ files?$`);
export const TILE = /^(Photo|Video) \d+_\d+\./;
/** Newest month first, so the first album has the most in it. */
export const FIRST_ALBUM = ACCOUNTS[0].name;

const log = (message) => console.log(`  ${message}`);

/** Whatever was started, in order; `cleanUp` takes it down backwards. A test may add its own. */
export const cleanups = [];
export async function cleanUp() {
  for (const step of cleanups.splice(0).reverse()) await step().catch((error) => console.error(`Cleaning up: ${error.message}`));
}
process.once("SIGINT", () => void cleanUp().then(() => process.exit(130)));

export async function openSession({ favorites = false } = {}) {
  await mkdir(ARTIFACTS, { recursive: true });
  for (const name of await readdir(ARTIFACTS)) if (!OTHERS.includes(name)) await rm(join(ARTIFACTS, name), { recursive: true, force: true });

  const device = await findOrStartDevice(log);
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
  } else if (!(await device.shell(`pm path ${PACKAGE} || true`)).includes("package:")) {
    throw new Error(`grabberX isn't installed and there is no APK at ${apk}. Build one: $env:GRABBERX_APK_ABI="x86_64"; npm run apk`);
  }

  const pc = new ThrowawayPc(ARTIFACTS, log, { favorites });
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
  return { device, pc };
}

/** A fresh install, up to the pairing screen. */
export async function startUnpaired(device) {
  await device.shell(`pm clear ${PACKAGE}`);
  await device.launch();
  await device.waitFor("Pairing link", 90_000);
}

/** Pairs from the pairing screen, and waits for the library. */
export async function pair(device, pc) {
  const link = await pc.pairingLink();
  // A busy emulator can take the tap before the field is ready for the keys.
  for (let attempt = 0; attempt < 4; attempt++) {
    await device.tapOn("Pairing link");
    await sleep(1500);
    await device.type(link);
    if (await device.waitFor(link, 8_000).catch(() => null)) break;
  }
  await device.shell("input keyevent 66");
  await device.waitFor(card(FIRST_ALBUM), 60_000);
  await sleep(2500);
}
