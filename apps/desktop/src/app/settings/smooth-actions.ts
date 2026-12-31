"use server";

import { ALGORITHM_CHOICES, ALGORITHMS, algorithmOf, INTERPOLATION_TARGETS, methodOf, withAlgorithm, withMethod } from "@grabberx/shared/lib/interpolation";
import type { AlgorithmChoice, InterpolationSettings, InterpolationTarget } from "@grabberx/shared/lib/interpolation";
import { lsfgNotInDll } from "@grabberx/shared/lib/lsfg";
import type { LsfgVersion } from "@grabberx/shared/lib/lsfg";
import type { LsfgStatus, SmoothCacheSettings } from "@grabberx/shared/lib/smooth-cache";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { removeCopy, saveCacheSettings } from "@/server/smooth/cache";
import { cancelJob } from "@/server/smooth/jobs";
import { LSFG_MISSING, lsfgStatus } from "@/server/smooth/lsfg";
import { rifeToolsDir } from "@/server/smooth/rife";
import { getSmoothSettings, saveSmoothSettings } from "@/server/smooth/settings";

async function answer<T>(work: () => Promise<T>, otherwise: string): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await work() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : otherwise };
  }
}

export async function saveSmoothSettingsAction(input: unknown): Promise<ActionResult<InterpolationSettings>> {
  return answer(() => saveSmoothSettings(input), "Those settings couldn't be saved.");
}

export interface SmoothChoice {
  algorithm: AlgorithmChoice;
  method: number;
  target: InterpolationTarget;
  /** The versions of LSFG this PC can run, so one is offered only where it works. */
  lsfg: LsfgVersion[];
  /** Whether this build has RIFE. */
  rife: boolean;
}

const choiceOf = async (settings: InterpolationSettings): Promise<SmoothChoice> => ({
  algorithm: algorithmOf(settings),
  method: methodOf(settings),
  target: settings.target,
  lsfg: (await lsfgStatus(settings.lsfgDll)).versions,
  rife: rifeToolsDir() !== null,
});

/** For the Motion page, after the path to Lossless.dll is changed. */
export async function lsfgStatusAction(): Promise<ActionResult<LsfgStatus>> {
  return answer(async () => lsfgStatus((await getSmoothSettings()).lsfgDll), "Lossless Scaling couldn't be looked for.");
}

/** What the player's motion menu shows as chosen. */
export async function getSmoothChoiceAction(): Promise<ActionResult<SmoothChoice>> {
  return answer(async () => choiceOf(await getSmoothSettings()), "The settings couldn't be read.");
}

/** A change from the player's motion menu: only what was picked, on top of the saved settings. */
export async function chooseSmoothAction(change: { algorithm?: string; method?: number; target?: string }): Promise<ActionResult<SmoothChoice>> {
  return answer(async () => {
    let settings = await getSmoothSettings();
    const algorithm = ALGORITHM_CHOICES.find((entry) => entry.id === change.algorithm);
    if (algorithm) settings = withAlgorithm(settings, algorithm.id);
    if (algorithm && settings.engine === "lsfg") {
      const { dll, versions } = await lsfgStatus(settings.lsfgDll);
      if (dll === null) throw new Error(LSFG_MISSING);
      if (!versions.includes(settings.lsfgVersion)) throw new Error(lsfgNotInDll(settings.lsfgVersion));
    }
    if (algorithm && settings.engine === "rife4" && rifeToolsDir() === null) throw new Error("RIFE isn't part of this build.");
    if (ALGORITHMS.some((entry) => entry.value === change.method)) settings = withMethod(settings, change.method!);
    const target = INTERPOLATION_TARGETS.find((entry) => entry === change.target);
    if (target) settings = { ...settings, target };
    return choiceOf(await saveSmoothSettings(settings));
  }, "That choice couldn't be saved.");
}

export async function saveSmoothCacheAction(change: Partial<SmoothCacheSettings>): Promise<ActionResult<SmoothCacheSettings>> {
  return answer(() => saveCacheSettings(change), "Those settings couldn't be saved.");
}

export async function stopSmoothJobAction(id: string): Promise<ActionResult<null>> {
  return answer(async () => {
    cancelJob(String(id));
    return null;
  }, "That couldn't be stopped.");
}

export async function deleteSmoothCopyAction(id: string): Promise<ActionResult<null>> {
  return answer(async () => {
    await removeCopy(String(id));
    return null;
  }, "That video couldn't be deleted.");
}
