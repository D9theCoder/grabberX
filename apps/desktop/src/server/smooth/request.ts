import "server-only";
import { createHash } from "node:crypto";
import { engineOptions, lsfgQuality } from "@grabberx/shared/lib/interpolation";
import type { Engine, InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import { lsfgNotInDll } from "@grabberx/shared/lib/lsfg";
import { RIFE_MODEL } from "@grabberx/shared/lib/rife";
import { madeWith } from "@grabberx/shared/lib/smooth-cache";
import { etagOf, MediaPathError, mimeTypeOf, statMediaFile } from "@/server/media";
import { copyKey, earlierNames } from "@/server/smooth/cache";
import type { Work } from "@/server/smooth/jobs";
import { dllStamp, findLosslessDll, LSFG_MISSING, lsfgToolsDir, lsfgVersions } from "@/server/smooth/lsfg";
import { rifeToolsDir } from "@/server/smooth/rife";
import { getSmoothSettings } from "@/server/smooth/settings";
import { prepareSmooth, smoothToolsDir } from "@/server/smooth/stream";
import type { SmoothPlan } from "@/server/smooth/stream";
import { findFfmpeg } from "@/server/video-poster";

/**
 * Everything but the frame rate that shapes the frames made. What it gives for a setting that was there before must stay
 * the same, or every copy made with it is made again: LSFG 3.1 has no version in it, as when there was no other. RIFE's
 * detail is the most it may use: a copy kept while it played can have been made with less.
 */
export function baseOf(account: string, path: string, version: string, plan: Pick<SmoothPlan, "source" | "output" | "width" | "height">, settings: InterpolationSettings): string {
  let engine: unknown[];
  if (settings.engine === "lsfg") engine = [dllStamp(settings.lsfgDll), lsfgQuality(settings), ...(settings.lsfgVersion === "3.1" ? [] : [settings.lsfgVersion])];
  else if (settings.engine === "rife4") engine = [RIFE_MODEL, settings.rifeDetail];
  else {
    const options = engineOptions(settings, plan.source.num / plan.source.den, plan.output.num / plan.output.den);
    const { rate: _rate, ...smooth } = JSON.parse(options.smooth) as Record<string, unknown>;
    engine = [options.super, options.analyse, smooth, options.halfSearch, options.nvof];
  }
  return createHash("sha1").update(JSON.stringify([1, account, path, version, plan.width, plan.height, settings.engine, engine])).digest("hex");
}

/** As `baseOf`. A copy made before the account was renamed has the one of its first name, and is no reason to make another. */
export async function keptBaseOf(account: string, path: string, version: string, plan: Parameters<typeof baseOf>[3], settings: InterpolationSettings): Promise<{ base: string; madeAs?: string }> {
  for (const { madeAs, base } of await earlierNames(account, path, version)) {
    if (baseOf(madeAs, path, version, plan, settings) === base) return { base, madeAs };
  }
  return { base: baseOf(account, path, version, plan, settings) };
}

export type Described =
  | { kind: "error"; error: string; status: number }
  | { kind: "unneeded"; settings: InterpolationSettings; followsSpeed: boolean }
  | { kind: "ready"; settings: InterpolationSettings; followsSpeed: boolean; work: Work };

const TOOLS: Record<Engine, () => string | null> = { svpflow: smoothToolsDir, lsfg: lsfgToolsDir, rife4: rifeToolsDir };

/** What a phone's request changes: its own choices on top of the saved settings, and what it can play. */
export interface Asker {
  adjust: (saved: InterpolationSettings) => InterpolationSettings;
  maxFps: number;
}

/** What smoothing this video would make, with the settings as they are now. */
export async function describeSmooth(account: string, path: string, screenFps: number | undefined, needsLibs: boolean, speed = 1, asker?: Asker): Promise<Described> {
  let file: Awaited<ReturnType<typeof statMediaFile>>;
  try {
    file = await statMediaFile(account, path);
  } catch (error) {
    if (error instanceof MediaPathError) return { kind: "error", error: error.message, status: error.status };
    return { kind: "error", error: "That file couldn't be read.", status: 500 };
  }
  if (!mimeTypeOf(file.name)?.startsWith("video/")) return { kind: "error", error: "Only videos can be smoothed.", status: 400 };

  const saved = await getSmoothSettings();
  let settings = asker ? asker.adjust(saved) : saved;
  const ffmpeg = await findFfmpeg();
  if (ffmpeg === null || (needsLibs && TOOLS[settings.engine]() === null)) {
    return { kind: "error", error: "Smooth motion isn't available in this build.", status: 501 };
  }
  if (settings.engine === "lsfg") {
    const dll = findLosslessDll(settings.lsfgDll);
    if (needsLibs && dll === null) return { kind: "error", error: LSFG_MISSING, status: 501 };
    // Never the other version in its place: what is on screen would not be what was chosen.
    if (needsLibs && dll !== null && !(await lsfgVersions(dll)).includes(settings.lsfgVersion)) return { kind: "error", error: lsfgNotInDll(settings.lsfgVersion), status: 501 };
    settings = { ...settings, lsfgDll: dll ?? "" };
  }
  const followsSpeed = settings.matchSpeed;
  const ready = await prepareSmooth(ffmpeg, file.full, settings, screenFps, followsSpeed ? speed : 1, asker?.maxFps);
  if (!ready) return { kind: "unneeded", settings, followsSpeed };
  const { plan, codec } = ready;
  const version = etagOf(file.info).replaceAll('"', "");
  const { base, madeAs } = await keptBaseOf(account, path, version, plan, settings);
  const fps = plan.output.num / plan.output.den;
  const work: Work = { key: copyKey(base, fps), base, fps, account, ...(madeAs === undefined ? {} : { madeAs }), path, version, file: file.full, madeWith: madeWith(settings, fps), ffmpeg, plan, settings, codec };
  return { kind: "ready", settings, followsSpeed, work };
}
