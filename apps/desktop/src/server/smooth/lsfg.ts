import "server-only";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { bundleName, LSFG_VERSIONS, replacedBundles } from "@grabberx/shared/lib/lsfg";
import type { LsfgVersion } from "@grabberx/shared/lib/lsfg";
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

export async function lsfgStatus(chosen: string): Promise<LsfgStatus> {
  const [built, dll] = [lsfgToolsDir() !== null, findLosslessDll(chosen)];
  return { built, dll, versions: built && dll !== null ? await lsfgVersions(dll) : [] };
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

const VERSIONS_KEY = Symbol.for("gather.smooth.lsfg-versions");
type Known = { stamp: string; versions: Promise<LsfgVersion[]> } | undefined;

/** The versions whose shaders are in this DLL, looked up once for each version of the file. */
export function lsfgVersions(dll: string): Promise<LsfgVersion[]> {
  const holder = globalThis as unknown as Record<symbol, Known>;
  const stamp = `${dll}|${dllStamp(dll)}`;
  const known = holder[VERSIONS_KEY];
  if (known?.stamp === stamp) return known.versions;
  const versions = readVersions(dll).catch((error: unknown): LsfgVersion[] => {
    console.error("grabberX: could not see which versions of LSFG are in Lossless.dll.", error);
    if (holder[VERSIONS_KEY]?.versions === versions) holder[VERSIONS_KEY] = undefined;
    // As before there was a choice. Running it says what is wrong; 4 is never taken for granted.
    return ["3.1"];
  });
  holder[VERSIONS_KEY] = { stamp, versions };
  return versions;
}

async function readVersions(dll: string): Promise<LsfgVersion[]> {
  const tools = lsfgToolsDir();
  if (tools === null) return [];
  const { stdout } = await promisify(execFile)(join(/*turbopackIgnore: true*/ tools, LSFG_HELPER), ["--dll", dll, "--versions"], { windowsHide: true, timeout: 20_000 });
  const lines = stdout.split(/\r?\n/);
  return LSFG_VERSIONS.filter((version) => lines.includes(version));
}

/** Raised when the way shaders are translated or packed changes, so phones fetch them again. */
const BUNDLE_FORMAT = 1;

export interface ShaderBundle {
  /** Names the version and the DLL it came from; a phone that holds the same one needs no download. */
  id: string;
  path: string;
}

const BUNDLES_KEY = Symbol.for("gather.smooth.lsfg-bundles");
type Bundles = Map<LsfgVersion, { stamp: string; bundle: Promise<ShaderBundle> }>;

/** The DLL's shaders of one version translated for a phone's Vulkan, made once for each version of the DLL. */
export function lsfgShaderBundle(dll: string, version: LsfgVersion): Promise<ShaderBundle> {
  const bundles = ((globalThis as unknown as Record<symbol, Bundles | undefined>)[BUNDLES_KEY] ??= new Map());
  const stamp = `${dll}|${dllStamp(dll)}`;
  const held = bundles.get(version);
  if (held?.stamp === stamp) return held.bundle;
  const bundle = makeBundle(dll, version);
  bundles.set(version, { stamp, bundle });
  // A failure is tried again the next time, not remembered.
  bundle.catch(() => {
    if (bundles.get(version)?.bundle === bundle) bundles.delete(version);
  });
  return bundle;
}

/** 3.1's is what it was before there was a choice, so a phone that holds those shaders isn't sent them again. */
export function bundleId(dll: Buffer, version: LsfgVersion): string {
  const what = version === "3.1" ? `${BUNDLE_FORMAT}\n` : `${BUNDLE_FORMAT}\n${version}\n`;
  return createHash("sha1").update(what).update(dll).digest("hex").slice(0, 16);
}

async function makeBundle(dll: string, version: LsfgVersion): Promise<ShaderBundle> {
  const tools = lsfgToolsDir();
  if (tools === null || !existsSync(join(/*turbopackIgnore: true*/ tools, TRANSLATOR))) throw new Error("This build can't prepare LSFG for a phone.");
  const id = bundleId(await readFile(/*turbopackIgnore: true*/ dll), version);
  const dir = join(gatherHome(), "lsfg-shaders");
  const path = join(dir, bundleName(version, id));
  if (existsSync(path)) return { id, path };
  await mkdir(dir, { recursive: true });
  const work = await mkdtemp(join(dir, "making-"));
  try {
    const run = promisify(execFile);
    await run(join(/*turbopackIgnore: true*/ tools, LSFG_HELPER), ["--dll", dll, "--lsfg", version, "--dump", work], { windowsHide: true, timeout: 60_000 });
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
  for (const name of replacedBundles(await readdir(dir), version, id)) await rm(join(dir, name), { force: true }).catch(() => {});
  return { id, path };
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}
