/**
 * Pictures of the phone app's real screens, for people and AI agents to look at: `npm run screens -w apps/mobile -- glass
 * dark album`, on an emulator on this PC. `screens:github` (on-github.mjs) takes them on GitHub instead. See
 * docs/OFFSCREEN-SHADER-RENDERING.md.
 */
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isGlass, readAsk } from "./lib/ask.mjs";

const asked = process.argv.slice(2).join(" ");
let ask;
try {
  ask = readAsk(asked);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

if (ask.tests !== undefined) {
  const { status } = spawnSync(process.execPath, [fileURLToPath(new URL("android.mjs", import.meta.url))], { stdio: "inherit", env: { ...process.env, E2E_ONLY: ask.tests } });
  process.exit(status ?? 1);
}

await import("./load-app.mjs");
const { ARTIFACTS, cleanUp, openSession } = await import("./lib/session.mjs");
const { tour } = await import("./lib/tour.mjs");
const { makeSheets, writeReadme } = await import("./lib/pictures.mjs");

/**
 * Without a graphics card a frame of glass takes over a second: most of a movement falls between two, and taps come before what they are
 * meant for. Fewer pixels make it more frames.
 */
const small = ask.looks.every(isGlass) && process.env.E2E_SLOW === "1";

const results = [];
let error = null;
for (const again of [false, true]) {
  let session = null;
  error = null;
  try {
    session = await openSession({ favorites: true, again });
    if (small) await session.device.resize(720);
    await tour(session, ask, results);
  } catch (cause) {
    error = cause;
    console.error(`\n${cause.stack}`);
  }
  const here = (await session?.device.here()) ?? false;
  if (here) {
    if (error) await session.device.screenshot(join(ARTIFACTS, "failed-stopped-here.png")).catch(() => {});
    const { faults, log } = await session.device.faults().catch((cause) => ({ faults: [cause.message], log: "" }));
    await writeFile(join(ARTIFACTS, "logcat.txt"), log);
    if (small) await session.device.resize();
    results.push({ test: "No crashes or errors in the log", result: faults.length > 0 ? "FAIL" : "PASS", seconds: 0, detail: faults[0] ?? "" });
  }
  // One more time with a fresh emulator when this one stopped by itself, for what is still missing. On GitHub (E2E_RETRIES) also
  // when it never got as far as the app.
  if (!error || again || here || !(session ? session.device.started : Number(process.env.E2E_RETRIES))) break;
  console.log("\nTrying once more with a new emulator");
  results.push({ test: "One emulator was enough", result: "PASS", seconds: 0, detail: `On another try, after: ${error.message}` });
  await cleanUp();
}
await cleanUp();
await writeFile(join(ARTIFACTS, "report.json"), JSON.stringify({ asked, results, ...(error ? { error: error.message } : {}) }, null, 2));
await writeReadme(ARTIFACTS, { asked, sheets: await makeSheets(ARTIFACTS) });
const failed = results.filter((r) => r.result === "FAIL");
for (const { test, detail } of failed) console.log(`✗ ${test}\n  ${detail}`);
console.log(`\nPictures: ${ARTIFACTS}`);
process.exit(failed.length > 0 || error ? 1 : 0);
