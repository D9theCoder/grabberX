// What both the tests (android.mjs) and the pictures (screens.mjs) start from: the emulator with the app on it, and a
// throwaway PC it can reach.
import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findOrStartDevice, matching, PACKAGE, sleep } from "./device.mjs";
import { ACCOUNTS, ThrowawayPc } from "./pc.mjs";

export const ARTIFACTS = fileURLToPath(new URL("../.artifacts/", import.meta.url));
/** Folders there that a run here leaves alone: the pictures of on-github.mjs and of scripts/glass. */
const OTHERS = ["github", "glass"];
const apk = process.env.E2E_APK ?? fileURLToPath(new URL("../../dist/grabberX-x86_64.apk", import.meta.url));

/** An account's card in the Library. The website it is from is said after its name, where that is known (`spokenAlbum`). */
export const card = (account) => new RegExp(`^${account}(, [^,]+)?, \\d+ files?$`);
export const TILE = /^(Photo|Video) [\w.-]+\.\w{3,4}(,|$)/;
/** Newest month first, so the first album has the most in it. */
export const FIRST_ALBUM = ACCOUNTS[0].name;

const log = (message) => console.log(`  ${message}`);

/** Whatever was started, in order; `cleanUp` takes it down backwards. A test may add its own. */
export const cleanups = [];
export async function cleanUp() {
  for (const step of cleanups.splice(0).reverse()) await step().catch((error) => console.error(`Cleaning up: ${error.message}`));
}
process.once("SIGINT", () => void cleanUp().then(() => process.exit(130)));

/** `again`: a second one in the same run, which adds to the first one's pictures. */
export async function openSession({ favorites = false, again = false } = {}) {
  await mkdir(ARTIFACTS, { recursive: true });
  if (!again) for (const name of await readdir(ARTIFACTS)) if (!OTHERS.includes(name)) await rm(join(ARTIFACTS, name), { recursive: true, force: true });

  const device = await findOrStartDevice(log, join(ARTIFACTS, `emulator${again ? "-again" : ""}.log`));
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
    if (!(await device.here())) return;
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
  await enterText(device, "Pairing link", await pc.pairingLink());
  await device.shell("input keyevent 66");
  await device.waitFor(card(FIRST_ALBUM), 60_000);
  await sleep(2500);
}

/**
 * Types into a field until it holds exactly this. A busy emulator can take the tap before the field is ready for the keys, and
 * a field whose value React holds can lose letters that come faster than it draws, so a wrong try is wiped and typed slower.
 */
export async function enterText(device, field, text) {
  let held = "";
  for (const piece of [24, 12, 6]) {
    await device.tapOn(field);
    await sleep(1500);
    // Ctrl+A, then Delete.
    await device.shell("input keycombination 113 29 && input keyevent 67");
    for (let at = 0; at < text.length; at += piece) {
      await device.type(text.slice(at, at + piece));
      await sleep(300);
    }
    for (let look = 0; look < 6; look++) {
      held = matching(await device.nodes(), field).map((node) => node.text).find((value) => value) ?? "";
      if (held === text) return;
      await sleep(700);
    }
    const same = [...text].findIndex((letter, at) => letter !== held[at]);
    console.log(`  "${field}" holds ${held.length} letters where ${text.length} were typed${same >= 0 ? `, wrong from the ${same + 1}th` : ""}; typing it again, slower`);
  }
  throw new Error(`"${field}" never held what was typed: it has ${held.length} letters of ${text.length}.`);
}
