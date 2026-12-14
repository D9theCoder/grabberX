import "server-only";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { LsfgStatus } from "@grabberx/shared/lib/smooth-cache";
import { devRoot } from "@/server/dev-root";
import { envLsfg, isPackaged } from "@/server/env";
import { gatherHome } from "@/server/store";

/**
 * LSFG runs the shaders inside the user's own copy of Lossless Scaling. grabberX ships only the program that runs them;
 * nothing of Lossless.dll is in the app, and what is taken from it stays on this PC and the phones paired with it.
 */

export const LSFG_HELPER = "grabberx-lsfg.exe";
const TRANSLATOR = "grabberx-lsfg-translate.exe";

export const LSFG_MISSING = "Lossless Scaling wasn't found. Install it, or set where Lossless.dll is under Settings, Motion.";

/** The folder with `grabberx-lsfg`, or null when this build has none. */
export function lsfgToolsDir(): string | null {
  if (process.platform !== "win32") return null;
  const dir = envLsfg() ?? (isPackaged() ? null : join(/*turbopackIgnore: true*/ devRoot(), "build", "lsfg", "bin"));
  return dir !== null && existsSync(join(/*turbopackIgnore: true*/ dir, LSFG_HELPER)) ? dir : null;
}

/** Steam keeps the list of its library folders in a text file of its own format; only the paths are wanted. */
function steamLibraries(steam: string): string[] {
  try {
    const text = readFileSync(/*turbopackIgnore: true*/ join(steam, "steamapps", "libraryfolders.vdf"), "utf8");
    return [...text.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]!.replaceAll("\\\\", "\\"));
  } catch {
    return [];
  }
}

/** The path set under Settings, or where Lossless Scaling's installer or Steam puts it. */
export function findLosslessDll(chosen: string): string | null {
  const own = chosen.trim().replace(/^"(.*)"$/, "$1");
  if (own !== "") return /lossless\.dll$/i.test(own) && existsSync(/*turbopackIgnore: true*/ own) ? own : null;
  if (process.platform !== "win32") return null;
  const programs = [process.env["ProgramFiles"], process.env["ProgramFiles(x86)"]].filter((dir): dir is string => !!dir);
  const steam = programs.map((dir) => join(/*turbopackIgnore: true*/ dir, "Steam"));
  const folders = [
    ...programs.map((dir) => join(/*turbopackIgnore: true*/ dir, "Lossless Scaling")),
    ...[...steam, ...steam.flatMap(steamLibraries)].map((dir) => join(/*turbopackIgnore: true*/ dir, "steamapps", "common", "Lossless Scaling")),
  ];
  return folders.map((dir) => join(/*turbopackIgnore: true*/ dir, "Lossless.dll")).find((file) => existsSync(/*turbopackIgnore: true*/ file)) ?? null;
}

export function lsfgStatus(chosen: string): LsfgStatus {
  return { built: lsfgToolsDir() !== null, dll: findLosslessDll(chosen) };
}

/** Changes when Lossless Scaling is updated, so a copy made with the old shaders isn't taken for one made now. */
export function dllStamp(path: string): string {
  try {
    const { size, mtimeMs } = statSync(/*turbopackIgnore: true*/ path);
    return `${size}-${Math.round(mtimeMs)}`;
  } catch {
    return "none";
  }
}

/** Raised when the way shaders are translated or packed changes, so phones fetch them again. */
const BUNDLE_FORMAT = 1;

export interface ShaderBundle {
  /** Names the DLL it came from; a phone that holds the same one needs no download. */
  id: string;
  path: string;
}

const BUNDLE_KEY = Symbol.for("gather.smooth.lsfg-bundle");
type Holder = { stamp: string; bundle: Promise<ShaderBundle> } | undefined;

/** The DLL's shaders translated for a phone's Vulkan, made once for each version of the DLL. */
export function lsfgShaderBundle(dll: string): Promise<ShaderBundle> {
  const holder = globalThis as unknown as Record<symbol, Holder>;
  const stamp = `${dll}|${dllStamp(dll)}`;
  const held = holder[BUNDLE_KEY];
  if (held?.stamp === stamp) return held.bundle;
  const bundle = makeBundle(dll);
  holder[BUNDLE_KEY] = { stamp, bundle };
  // A failure is tried again the next time, not remembered.
  bundle.catch(() => {
    if (holder[BUNDLE_KEY]?.bundle === bundle) holder[BUNDLE_KEY] = undefined;
  });
  return bundle;
}

async function makeBundle(dll: string): Promise<ShaderBundle> {
  const tools = lsfgToolsDir();
  if (tools === null || !existsSync(join(/*turbopackIgnore: true*/ tools, TRANSLATOR))) throw new Error("This build can't prepare LSFG for a phone.");
  const id = createHash("sha1").update(`${BUNDLE_FORMAT}\n`).update(await readFile(/*turbopackIgnore: true*/ dll)).digest("hex").slice(0, 16);
  const dir = join(gatherHome(), "lsfg-shaders");
  const path = join(dir, `${id}.bin`);
  if (existsSync(path)) return { id, path };
  await mkdir(dir, { recursive: true });
  const work = await mkdtemp(join(dir, "making-"));
  try {
    const run = promisify(execFile);
    await run(join(/*turbopackIgnore: true*/ tools, LSFG_HELPER), ["--dll", dll, "--dump", work], { windowsHide: true, timeout: 60_000 });
    const ids = (await readdir(work)).filter((name) => name.endsWith(".dxbc")).map((name) => Number(name.slice(0, -5)));
    ids.sort((a, b) => a - b);
    // Flush-only: a phone's card may not keep denormal numbers, and on the PC it changes no pixel.
    const pairs = ids.flatMap((shader) => [join(work, `${shader}.dxbc`), join(work, `${shader}.spv`)]);
    await run(join(/*turbopackIgnore: true*/ tools, TRANSLATOR), ["--flush-only", ...pairs], { windowsHide: true, timeout: 120_000 });
    const parts: Buffer[] = [Buffer.from("LSFG"), uint32(BUNDLE_FORMAT), uint32(ids.length)];
    for (const shader of ids) {
      const code = await readFile(join(work, `${shader}.spv`));
      parts.push(uint32(shader), uint32(code.length), code);
    }
    const whole = join(work, "bundle");
    await writeFile(whole, Buffer.concat(parts));
    await rename(whole, path);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
  // Shaders of an earlier version of the DLL are of no further use.
  for (const name of await readdir(dir)) {
    if (name.endsWith(".bin") && name !== `${id}.bin`) await rm(join(dir, name), { force: true }).catch(() => {});
  }
  return { id, path };
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}
