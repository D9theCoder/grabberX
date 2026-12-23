/**
 * Pictures of the phone app's real screens, for people and AI agents to look at: `npm run screens -w apps/mobile -- glass
 * dark album`, on an emulator on this PC. `screens:github` (on-github.mjs) takes them on GitHub instead. See
 * docs/OFFSCREEN-SHADER-RENDERING.md.
 */
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAsk } from "./lib/ask.mjs";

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

let results = [];
let error = null;
let session = null;
try {
  session = await openSession({ favorites: true });
  results = await tour(session, ask);
} catch (cause) {
  error = cause;
  console.error(`\n${cause.stack}`);
  await session?.device.screenshot(join(ARTIFACTS, "failed-stopped-here.png")).catch(() => {});
}
if (session) {
  const { faults, log } = await session.device.faults().catch((cause) => ({ faults: [cause.message], log: "" }));
  await writeFile(join(ARTIFACTS, "logcat.txt"), log);
  results.push({ test: "No crashes or errors in the log", result: faults.length > 0 ? "FAIL" : "PASS", seconds: 0, detail: faults[0] ?? "" });
}
await cleanUp();
await writeFile(join(ARTIFACTS, "report.json"), JSON.stringify({ asked, results, ...(error ? { error: error.message } : {}) }, null, 2));
await writeReadme(ARTIFACTS, { asked, sheets: await makeSheets(ARTIFACTS) });
const failed = results.filter((r) => r.result === "FAIL");
for (const { test, detail } of failed) console.log(`✗ ${test}\n  ${detail}`);
console.log(`\nPictures: ${ARTIFACTS}`);
process.exit(failed.length > 0 || error ? 1 : 0);
