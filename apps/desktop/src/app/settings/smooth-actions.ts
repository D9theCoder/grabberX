"use server";

import { ALGORITHM_CHOICES, ALGORITHMS, algorithmOf, INTERPOLATION_TARGETS, isLiveEngine, methodOf, withAlgorithm, withMethod } from "@grabberx/shared/lib/interpolation";
import type { AlgorithmChoice, InterpolationSettings, InterpolationTarget } from "@grabberx/shared/lib/interpolation";
import type { LsfgStatus, SmoothCacheSettings } from "@grabberx/shared/lib/smooth-cache";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { aiEngineReady, installAiEngine, removeAiEngine, stopAiInstall } from "@/server/smooth/ai-runtime";
import { removeCopy, saveCacheSettings } from "@/server/smooth/cache";
import { cancelAiJobs, cancelJob, enqueue } from "@/server/smooth/jobs";
import { findLosslessDll, LSFG_MISSING, lsfgStatus } from "@/server/smooth/lsfg";
import { toolsDirFor } from "@/server/smooth/stream";
import { describeSmooth } from "@/server/smooth/request";
import { screenRateOf } from "@/server/smooth/screen";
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
  /** Whether this PC can run LSFG, so it is offered only where it works. */
  lsfg: boolean;
}

const choiceOf = (settings: InterpolationSettings): SmoothChoice => ({
  algorithm: algorithmOf(settings),
  method: methodOf(settings),
  target: settings.target,
  lsfg: toolsDirFor({ engine: "lsfg", lsfgDll: settings.lsfgDll }) !== null,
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
    if (algorithm?.id === "lsfg" && findLosslessDll(settings.lsfgDll) === null) throw new Error(LSFG_MISSING);
    if (algorithm) settings = withAlgorithm(settings, algorithm.id);
    if (ALGORITHMS.some((entry) => entry.value === change.method)) settings = withMethod(settings, change.method!);
    const target = INTERPOLATION_TARGETS.find((entry) => entry === change.target);
    if (target) settings = { ...settings, target };
    return choiceOf(await saveSmoothSettings(settings));
  }, "That choice couldn't be saved.");
}

export async function saveSmoothCacheAction(change: Partial<SmoothCacheSettings>): Promise<ActionResult<SmoothCacheSettings>> {
  return answer(() => saveCacheSettings(change), "Those settings couldn't be saved.");
}

/** Makes a saved copy of one video, ahead of anything else waiting. */
export async function processSmoothAction(account: string, path: string, screen: number): Promise<ActionResult<null>> {
  return answer(async () => {
    const described = await describeSmooth(String(account), String(path), screenRateOf(screen), true);
    if (described.kind === "error") throw new Error(described.error);
    if (described.kind === "unneeded") return null;
    if (!isLiveEngine(described.settings.engine) && !aiEngineReady()) throw new Error("Set up the AI engine under Settings, Motion, first.");
    enqueue(described.work, true);
    return null;
  }, "That video couldn't be queued.");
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

export async function setUpAiAction(): Promise<ActionResult<null>> {
  return answer(async () => {
    installAiEngine();
    return null;
  }, "The AI engine couldn't be set up.");
}

export async function stopAiSetupAction(): Promise<ActionResult<null>> {
  return answer(async () => {
    stopAiInstall();
    return null;
  }, "The setup couldn't be stopped.");
}

export async function removeAiAction(): Promise<ActionResult<null>> {
  return answer(async () => {
    cancelAiJobs();
    await removeAiEngine();
    return null;
  }, "The AI engine couldn't be removed.");
}
