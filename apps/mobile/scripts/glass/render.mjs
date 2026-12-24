/**
 * Draws the phone's Liquid Glass to pictures, with no phone and no emulator: `npm run glass -w apps/mobile`. It takes seconds,
 * so it is the way to see what a change to the shader or to GlassLens.kt does. See docs/OFFSCREEN-SHADER-RENDERING.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { SCENES } from "./scenes.mjs";

const OUT = fileURLToPath(new URL("../../e2e/.artifacts/glass/", import.meta.url));
/** dp of a sheet that one core works out at a time. */
const BAND = 320;
const HELP = `npm run glass -w apps/mobile -- [scenes] [light|dark] [setting=value …] [behind=picture.png] [density=2]

Scenes (all of them when none is named):
${Object.entries(SCENES).map(([name, { about }]) => `  ${name.padEnd(10)}${about}`).join("\n")}

Settings are those of Settings, Glass, for example: bendStyle=bezel transparency=90 tint=#ff375f
A higher density (px in a dp) shows finer detail and takes longer; the emulator on GitHub has 2.625.`;

function read(args) {
  const scenes = [];
  const themes = [];
  const settings = {};
  let density = 2;
  let behind = null;
  for (const arg of args) {
    const [, name, value] = /^([A-Za-z]+)=(.+)$/.exec(arg) ?? [];
    if (Object.hasOwn(SCENES, arg)) scenes.push(arg);
    else if (arg === "light" || arg === "dark") themes.push(arg);
    else if (name === "density") density = Number(value);
    else if (name === "behind") behind = resolve(process.env.INIT_CWD ?? ".", value);
    else if (name) settings[name] = { true: true, false: false, null: null }[value] ?? (Number.isNaN(Number(value)) ? value : Number(value));
    else throw new Error(`"${arg}" means nothing here.\n\n${HELP}`);
  }
  if (!(density >= 1 && density <= 4)) throw new Error("density is how many px a dp has on the phone, from 1 to 4.");
  return { scenes: scenes.length > 0 ? scenes : Object.keys(SCENES), themes: themes.length > 0 ? themes : ["light", "dark"], settings, density, behind };
}

/** One band of a scene in one theme, as a PNG. */
async function drawBand({ scene, theme, changes, density, behind, from, to }) {
  const { settingsWith } = await import("./app-glass.mjs");
  const { Sheet } = await import("./paint.mjs");
  const { width = 360, height, draw } = SCENES[scene];
  const sheet = new Sheet(width, height, { density, dark: theme === "dark", settings: settingsWith(changes), screen: { width: 411, height: 914 }, from, to });
  sheet.behind = behind ? readFileSync(behind) : null;
  sheet.changed = (more) => settingsWith({ ...changes, ...more });
  draw(sheet);
  return sheet.toPng();
}

/** All bands, on as many cores as there are: Skia has no graphics card here, and works out pixel by pixel. */
async function drawAll(jobs) {
  const waiting = jobs.map((job, i) => ({ job, i }));
  const done = [];
  await Promise.all(
    Array.from({ length: Math.min(jobs.length, availableParallelism()) }, async () => {
      const worker = new Worker(new URL(import.meta.url));
      try {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          done[next.i] = await new Promise((answer, fail) => {
            worker.removeAllListeners();
            worker.once("message", ({ png, problem }) => (problem ? fail(new Error(problem)) : answer(Buffer.from(png))));
            worker.once("error", fail);
            worker.postMessage(next.job);
          });
        }
      } finally {
        await worker.terminate();
      }
    }),
  );
  return done;
}

async function main() {
  if (process.argv.slice(2).some((arg) => /^(-h|--help|help)$/.test(arg))) return console.log(HELP);
  const { scenes, themes, settings: changes, density, behind } = read(process.argv.slice(2));
  const { changedSince, settingsWith } = await import("./app-glass.mjs");
  const { sideBySide } = await import("./paint.mjs");
  settingsWith(changes);
  const started = Date.now();
  const jobs = scenes.flatMap((scene) =>
    themes.flatMap((theme) => {
      const { height } = SCENES[scene];
      const bands = Math.ceil(height / BAND);
      return Array.from({ length: bands }, (_, i) => ({ scene, theme, changes, density, behind, from: (height * i) / bands, to: (height * (i + 1)) / bands }));
    }),
  );
  const done = await drawAll(jobs);
  mkdirSync(OUT, { recursive: true });
  for (const scene of scenes) {
    const file = join(OUT, `${scene}.png`);
    writeFileSync(file, sideBySide(themes.map((theme) => done.filter((_, i) => jobs[i].scene === scene && jobs[i].theme === theme))));
    console.log(file);
  }
  console.log(`${themes.join(" beside ")}, in ${Math.round((Date.now() - started) / 1000)} s`);
  const old = changedSince();
  if (old.length > 0) {
    console.log("\nChanged in Kotlin since it was copied into scripts/glass/app-glass.mjs, so presses, neighbours or droplets may be drawn as they were before:");
    for (const { part, now } of old) console.log(`  ${part} (now ${now})`);
  }
  return undefined;
}

if (isMainThread) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else {
  parentPort.on("message", (job) => {
    drawBand(job).then(
      (png) => parentPort.postMessage({ png }),
      (error) => parentPort.postMessage({ problem: error.message }),
    );
  });
}
