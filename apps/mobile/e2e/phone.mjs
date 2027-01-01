/**
 * The debug app on a real phone over USB, with a made-up library: `npm run phone`. See README.md, "On your own phone".
 *
 * It is an app of its own (grabberX Test), so the person's grabberX, its files and its pairing are never opened or changed. It reads
 * its JavaScript from Metro, and its library from a throwaway PC. Ctrl+C stops both; `-- --remove` takes the app off the phone.
 * While it runs, `npm run snap` (snap.mjs) photographs the pages.
 */
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { adb, findPhone, METRO } from "./lib/own-phone.mjs";

process.env.EXPO_PUBLIC_NO_WARNING_BAR = "1";
const mobile = fileURLToPath(new URL("..", import.meta.url));
const apk = join(mobile, "dist", "grabberX.test-debug.apk");
process.env.E2E_APK = apk;
await findPhone();

await import("./load-app.mjs");
const { TEST_PACKAGE } = await import("./lib/device.mjs");
if (process.argv.includes("--remove")) {
  console.log(await adb("-s", process.env.E2E_SERIAL, "uninstall", TEST_PACKAGE));
  process.exit(0);
}
if (!existsSync(apk)) throw new Error(`Build the app first: $env:GRABBERX_VARIANT = "test"; npm run apk:debug`);

const { ARTIFACTS, cleanUp, cleanups, openSession, pair, startUnpaired } = await import("./lib/session.mjs");
try {
  const { device, pc } = await openSession({ favorites: true });
  const metro = spawn(process.execPath, [fileURLToPath(import.meta.resolve("expo/bin/cli")), "start", "--localhost", "--port", String(METRO)], {
    cwd: mobile,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = createWriteStream(join(ARTIFACTS, "metro.log"));
  metro.stdout.pipe(output, { end: false });
  metro.stderr.pipe(output, { end: false });
  cleanups.push(async () => {
    if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(metro.pid)]);
    else metro.kill();
    await device.adb("reverse", "--remove", `tcp:${METRO}`);
  });
  await device.adb("reverse", `tcp:${METRO}`, `tcp:${METRO}`);
  await device.until("Metro", async () => {
    if (metro.exitCode !== null) throw new Error("Metro stopped. See metro.log.");
    return fetch(`http://127.0.0.1:${METRO}/status`).then((answer) => answer.ok, () => false);
  }, 90_000);
  // Made before the app asks for it: the first time takes longer than the app is waited for.
  console.log("  Bundling the app's JavaScript");
  const bundle = await fetch(`http://127.0.0.1:${METRO}/.expo/.virtual-metro-entry.bundle?platform=android&dev=true&lazy=true&minify=false`);
  await bundle.arrayBuffer();
  if (!bundle.ok) throw new Error("The app's JavaScript can't be bundled. See metro.log.");
  if (await device.locked()) console.log("Unlock the phone to go on.");
  await device.until("the phone to be unlocked", async () => !(await device.locked()), 30 * 60_000, 1000);
  // The screen stays on while the test app is in front, without a change to the phone's settings.
  const awake = setInterval(() => void device.inFront().then((ours) => ours && device.shell("input keyevent KEYCODE_WAKEUP")).catch(() => {}), 10_000);
  cleanups.push(async () => clearInterval(awake));
  await startUnpaired(device);
  await pair(device, pc);
  await pc.allowDownloads(true);
  await pc.allowManaging(true);
  console.log("Ready: grabberX Test is open on the phone with the made-up library. Ctrl+C stops it.");
  await new Promise(() => setInterval(() => {}, 60_000));
} catch (error) {
  console.error(error.message);
  await cleanUp();
  process.exit(1);
}
