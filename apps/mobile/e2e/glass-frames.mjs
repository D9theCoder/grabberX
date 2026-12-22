/**
 * Measures what glass costs a scroll on a real phone: the time per frame in which Android walks the views of the page
 * (docs/postmortems/2026-12-22-liquid-glass-frame-drops.md). Reads only grabberX's own frame times, no picture.
 *
 *   npm run frames -w apps/mobile                 scroll the page until it says it is done
 *   npm run frames -w apps/mobile -- --from <file>  a saved `dumpsys gfxinfo ... framestats`
 *
 * It asks the phone once, at the end: each question stops the app for about 45 ms, so asking all the time makes the
 * very drops it looks for.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const APP = "com.grabberx.mobile";
const SECONDS = 8;
/** Half of a frame's 8.3 ms at 120 Hz went to this before the fix, and under 2 after it. */
const BUDGET_MS = 3;
const ENOUGH = 60;

const adb = (...args) =>
  execFileSync(process.env.ADB ?? join(process.env.LOCALAPPDATA ?? "", "Android/Sdk/platform-tools/adb.exe"), args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

function syncTimes(dump) {
  const times = [];
  let columns = null;
  for (const line of dump.split(/\r?\n/)) {
    if (line.startsWith("Flags,")) {
      columns = line.split(",");
      continue;
    }
    if (!columns || !/^\d+,[-\d,]+$/.test(line)) continue;
    const values = line.split(",").map(Number);
    const at = (name) => values[columns.indexOf(name)];
    if (at("FrameCompleted") > 0) times.push((at("IssueDrawCommandsStart") - at("SyncStart")) / 1e6);
  }
  return times.sort((a, b) => a - b);
}

async function fromPhone() {
  adb("shell", "dumpsys", "gfxinfo", APP, "reset");
  console.log(`Scroll the page for ${SECONDS} seconds, away from its top and bottom, until this says it is done…`);
  await wait(SECONDS * 1000);
  return adb("shell", "dumpsys", "gfxinfo", APP, "framestats");
}

const saved = process.argv.indexOf("--from");
const times = syncTimes(saved > 0 ? readFileSync(process.argv[saved + 1], "utf8") : await fromPhone());
if (times.length < ENOUGH) {
  console.error(`Only ${times.length} frames: scroll the whole time, with grabberX in front.`);
  process.exit(2);
}
const median = times[times.length >> 1];
const good = median < BUDGET_MS;
console.log(`${good ? "PASS" : "FAIL"}: ${median.toFixed(1)} ms per frame over ${times.length} frames (budget ${BUDGET_MS} ms)`);
process.exit(good ? 0 : 1);
