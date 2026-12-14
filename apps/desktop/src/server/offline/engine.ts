import "server-only";
import { stat } from "node:fs/promises";
import { cpus } from "node:os";
import { join } from "node:path";
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import { OFFLINE_QUALITY_SPECS, offlinePresetId } from "@grabberx/shared/lib/offline";
import type {
  OfflineEngineStatus,
  OfflineEstimate,
  OfflineIndexFile,
  OfflinePause,
  OfflinePlanEntry,
  OfflinePlanResponse,
  OfflineQuality,
  OfflineSettings,
} from "@grabberx/shared/lib/offline";
import { getDerivativeCache, offlineCopyKey } from "@/server/offline/cache";
import type { CachedCopy } from "@/server/offline/cache";
import { clearOfflineFailure, hasOfflineFailure, loadOfflineFailures, offlineRetryAt, recordOfflineFailure } from "@/server/offline/failures";
import { detectGpuEncoder, getOfflineEncoderStatus } from "@/server/offline/ffmpeg";
import { prepareImage } from "@/server/offline/images";
import { getOfflineIndexSnapshot } from "@/server/offline/index";
import { buildOfflinePlan, comparePlanOrder, pathInAccount, PlanTracker, planTotals } from "@/server/offline/plan";
import type { CopyOutcome } from "@/server/offline/plan";
import { isPluggedIn } from "@/server/offline/power";
import { getOfflineSettings } from "@/server/offline/settings";
import { getOfflineThumbnail, hasOfflineThumbnail, isGalleryDlRunActive } from "@/server/offline/thumbs";
import { prepareVideo } from "@/server/offline/videos";
import { resolveAccountDir } from "@/server/paths";
import { globalSingleton } from "@/server/singleton";
import { getSettings } from "@/server/store";
import { findFfmpeg } from "@/server/video-poster";
import { folderChanges } from "@/server/warm-signal";

const PAUSE_POLL_MS = 5_000;
const IDLE_MS = 30_000;
const BATTERY_THUMB_RECHECK_MS = 30_000;
/** How long a file is left alone when it changed since it was listed, or the system refused to copy it. */
const SKIP_MS = 10 * 60_000;
const AVERAGE_WEIGHT = 0.3;
const CRASH_PAUSE_MS = 2_000;

interface Job {
  entry: OfflinePlanEntry;
  file: OfflineIndexFile;
  key: string;
  quality: OfflineQuality;
  controller: AbortController;
  percent: number | null;
}

interface CopyRef {
  account: string;
  path: string;
  v: string;
  kind: MediaKind;
}

const NO_FILES: OfflineIndexFile[] = [];

const isHeld = (kind: MediaKind, settings: OfflineSettings) => (kind === "image" ? settings.pauseImages : settings.pauseVideos);
const isWanted = (kind: MediaKind, settings: OfflineSettings) =>
  settings.enabled && (kind === "image" ? settings.includeImages : settings.includeVideos);
const budgetBytes = (settings: OfflineSettings) => Math.min(settings.phoneBudgetMB, settings.pcCacheMB) * 1024 * 1024;
const keyOf = (ref: CopyRef, quality: OfflineQuality) =>
  offlineCopyKey(ref.account, ref.path, ref.v, offlinePresetId(ref.kind, quality));

// The plan is rebuilt after every copy and asks for each listed file's key; hashing them all again holds up the
// server for as long as the copies keep finishing.
const listedKeys = new WeakMap<OfflineIndexFile, { quality: OfflineQuality; key: string }>();

function listedKey(file: OfflineIndexFile, quality: OfflineQuality): string {
  const known = listedKeys.get(file);
  if (known?.quality === quality) return known.key;
  const key = keyOf({ account: file.account, path: pathInAccount(file), v: file.v, kind: file.kind }, quality);
  listedKeys.set(file, { quality, key });
  return key;
}

/** The type a file served as it is goes out with. */
function passExt(name: string, contentType?: string): string {
  const ext = contentType ? contentType.slice("image/".length) : name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "png" || ext === "webp" ? ext : "jpeg";
}

async function sourceUnchanged(path: string, file: OfflineIndexFile): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info !== null && info.size === file.size && Math.floor(info.mtimeMs) === file.mtime;
}

/** The file's path on disk, or null when it cannot be resolved inside its account. */
function resolvePath(mediaRoot: string, file: OfflineIndexFile): string | null {
  try {
    return join(resolveAccountDir(mediaRoot, file.account), ...pathInAccount(file).split("/"));
  } catch {
    return null;
  }
}

/**
 * Makes the offline copies for as long as the feature is on, without anyone asking: the files the plan lists
 * (newest first, within the phone's budget) that have no copy yet. Images and videos run in separate lanes, so a long
 * video never holds the pictures back. Nothing ends a lane but `stop()`; every problem is a pause, a retry or a note.
 */
export class OfflineEngine {
  readonly tracker = new PlanTracker();
  private readonly cache = getDerivativeCache();
  private readonly imageWorkers = cpus().length <= 4 ? 1 : 2;
  private running = false;
  private loop: Promise<unknown> | null = null;
  /** The library or the settings changed: list the files again. */
  private filesDirty = true;
  /** A copy changed: rebuild the plan from the files already listed. */
  private entriesDirty = true;
  private filesGeneration = 0;
  private thumbsScanned = "";
  /** Files whose thumbnail was dealt with, so a new listing only looks up what it added or changed. */
  private readonly thumbed = new Set<string>();
  private planKey = "";
  private refreshing: Promise<void> | null = null;
  private listed: readonly OfflineIndexFile[] | null = null;
  private ordered: OfflineIndexFile[] = [];
  private files = new Map<string, OfflineIndexFile>();
  private readonly inFlight = new Map<string, Job>();
  private readonly priority = new Set<string>();
  private readonly skipUntil = new Map<string, number>();
  private readonly waiters = new Set<() => void>();
  private lanePause: Record<MediaKind, OfflinePause | null> = { image: null, video: null };
  private averageMs: Record<MediaKind, number | null> = { image: null, video: null };
  private noFfmpeg = false;
  private overBudget = false;

  constructor() {
    this.cache.onChange(() => {
      this.entriesDirty = true;
    });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const images = Array.from({ length: this.imageWorkers }, () => this.worker("image"));
    this.loop = Promise.all([...images, this.worker("video"), this.thumbLane()]);
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const job of this.inFlight.values()) job.controller.abort();
    this.wake();
    await this.loop;
    this.loop = null;
  }

  /** Something changed that the lanes should look at now: new files, new settings, a phone's request. */
  private wake(): void {
    for (const resolve of [...this.waiters]) resolve();
  }

  /** The library or the settings changed, so the file list and the plan are out of date. */
  invalidate(): void {
    this.filesDirty = true;
    this.wake();
  }

  /** A phone asked for this file, so it goes to the front of its lane. */
  prioritize(id: string): void {
    if (this.priority.has(id)) return;
    this.priority.add(id);
    this.wake();
  }

  /** Resolves true when the time ran out, false when something woke it first (or the engine is not running). */
  private sleepOrWake(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (!this.running) return resolve(false);
      const done = (timedOut: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        resolve(timedOut);
      };
      const wake = () => done(false);
      const timer = setTimeout(() => done(true), ms);
      this.waiters.add(wake);
    });
  }

  private async checkFfmpeg(): Promise<void> {
    this.noFfmpeg = (await findFfmpeg()) === null;
  }

  /** The copies are read from a folder; the cache loads it before the first answer. */
  async ready(): Promise<void> {
    await Promise.all([this.cache.load(), loadOfflineFailures(), this.checkFfmpeg()]);
  }

  private copyOf(file: OfflineIndexFile, quality: OfflineQuality): CopyOutcome {
    const key = listedKey(file, quality);
    const copy = this.cache.get(key);
    if (copy) return { state: "ready", bytes: copy.size };
    if ((file.kind === "video" && this.noFfmpeg) || hasOfflineFailure(key)) return { state: "failed" };
    return { state: "pending" };
  }

  /**
   * Brings the plan up to date when anything it depends on changed. Callers that arrive meanwhile share the work.
   * A computation clears the "changed" flags when it starts, so while one is running they say nothing about the plan:
   * a caller that trusted them would read the old plan, find no work, and sleep through the news.
   */
  private async refreshPlan(settings: OfflineSettings): Promise<void> {
    const key = JSON.stringify(settings);
    while (this.refreshing) await this.refreshing;
    if (key === this.planKey && !this.filesDirty && !this.entriesDirty) return;
    this.refreshing = this.compute(settings, key).finally(() => {
      this.refreshing = null;
    });
    await this.refreshing;
  }

  private async compute(settings: OfflineSettings, key: string): Promise<void> {
    await this.ready();
    const relist = this.filesDirty || key !== this.planKey;
    if (relist) {
      this.filesDirty = false;
      const listed = settings.enabled ? (await getOfflineIndexSnapshot(settings)).files : NO_FILES;
      // The listing is cached until a folder changes, so the same array means nothing new: skip the sort.
      if (listed !== this.listed) {
        this.listed = listed;
        this.ordered = [...listed].sort(comparePlanOrder);
        this.files = new Map(listed.map((file) => [file.id, file]));
        this.filesGeneration += 1;
      }
    }
    this.entriesDirty = false;
    this.planKey = key;

    for (const job of this.inFlight.values()) {
      const { kind } = job.file;
      if (!isWanted(kind, settings) || isHeld(kind, settings) || job.quality !== settings.quality) job.controller.abort();
    }

    const entries = settings.enabled
      ? buildOfflinePlan({
          files: this.ordered,
          sorted: true,
          quality: settings.quality,
          budgetBytes: budgetBytes(settings),
          copyOf: (file) => this.copyOf(file, settings.quality),
        })
      : [];
    this.overBudget = entries.length < this.ordered.length;
    this.tracker.update(entries);

    // What the plan does not keep (an old quality, a removed file) is dropped, and the cache stays under its limit.
    const limit = settings.pcCacheMB * 1024 * 1024;
    if (relist || this.cache.bytes > limit) {
      await this.cache.prune(limit, new Set(entries.map((entry) => listedKey(this.files.get(entry.id)!, settings.quality))));
    }
  }

  private nextJob(kind: MediaKind, settings: OfflineSettings): Job | null {
    const now = Date.now();
    const eligible = (entry: OfflinePlanEntry): boolean => {
      if (entry.kind !== kind || entry.state !== "pending" || this.inFlight.has(entry.id)) return false;
      if ((this.skipUntil.get(entry.id) ?? 0) > now) return false;
      return offlineRetryAt(keyOf(entry, settings.quality)) <= now;
    };
    const entries = this.tracker.current;
    let chosen: OfflinePlanEntry | undefined;
    if (this.priority.size > 0) {
      chosen = entries.find((entry) => this.priority.has(entry.id) && eligible(entry));
      const pending = new Set(entries.filter((entry) => entry.state === "pending").map((entry) => entry.id));
      for (const id of this.priority) if (!pending.has(id)) this.priority.delete(id);
    }
    chosen ??= entries.find(eligible);
    const file = chosen && this.files.get(chosen.id);
    if (!chosen || !file) return null;
    const job: Job = {
      entry: chosen,
      file,
      key: keyOf(chosen, settings.quality),
      quality: settings.quality,
      controller: new AbortController(),
      percent: null,
    };
    this.inFlight.set(chosen.id, job);
    return job;
  }

  private async pauseReason(kind: MediaKind, settings: OfflineSettings): Promise<OfflinePause | null> {
    if (isHeld(kind, settings)) return kind === "image" ? "images" : "videos";
    if (settings.onlyWhenPluggedIn && !(await isPluggedIn())) return "battery";
    if (kind === "video" && isGalleryDlRunActive()) return "download";
    return null;
  }

  /**
   * Waits for work. The folder-change signal can be missed when the server loads two copies of a module, so the image
   * lane also looks at the library again each time its wait runs out; the listing is cached, so that is cheap.
   * Being woken is not a reason to look again: whoever woke it says what changed.
   */
  private async idle(kind: MediaKind): Promise<void> {
    const timedOut = await this.sleepOrWake(IDLE_MS);
    if (kind === "image" && timedOut) this.filesDirty = true;
  }

  private async worker(kind: MediaKind): Promise<void> {
    while (this.running) {
      try {
        const settings = await getOfflineSettings();
        await this.refreshPlan(settings);
        const wanted = isWanted(kind, settings);
        const pause = wanted ? await this.pauseReason(kind, settings) : null;
        this.lanePause[kind] = pause;
        if (pause) {
          await this.sleepOrWake(PAUSE_POLL_MS);
          continue;
        }
        const job = wanted ? this.nextJob(kind, settings) : null;
        if (job) await this.runJob(job, settings);
        else await this.idle(kind);
      } catch (error) {
        // A lane that stops is a feature that quietly stops working, so wait a moment and go on.
        console.error(`grabberX: the offline ${kind} lane hit a problem and carries on.`, error);
        await this.sleepOrWake(CRASH_PAUSE_MS);
      }
    }
  }

  private async runJob(job: Job, settings: OfflineSettings): Promise<void> {
    const { file, key, controller } = job;
    const started = Date.now();
    let fullPath: string | null = null;
    let counted = false;
    const skip = () => this.skipUntil.set(file.id, Date.now() + SKIP_MS);
    try {
      fullPath = resolvePath((await getSettings()).mediaRoot, file);
      if (!fullPath || !(await sourceUnchanged(fullPath, file))) {
        // The listing is stale: the file moved or changed since it was listed. Leave it alone until the next listing.
        skip();
        this.filesDirty = true;
        return;
      }
      counted = await this.makeCopy(job, fullPath, settings);
    } catch (error) {
      if (controller.signal.aborted) return;
      counted = true;
      // A system error (a locked file, a full disk) says nothing about the file; an error from the decoder does.
      // Either way it is left alone for a while, or a full disk would have the same file tried again at once, forever.
      if ((error as NodeJS.ErrnoException).code !== undefined) skip();
      // A still picture the decoder rejects will be rejected again, so it is not retried; a video may fail for a passing reason.
      else if (fullPath !== null && (await sourceUnchanged(fullPath, file))) await recordOfflineFailure(key, { settled: file.kind === "image" });
      console.error(`grabberX: could not make the offline copy of ${file.id}.`, error);
    } finally {
      this.inFlight.delete(file.id);
      this.priority.delete(file.id);
      if (counted) {
        const took = Date.now() - started;
        const previous = this.averageMs[file.kind];
        this.averageMs[file.kind] = previous === null ? took : previous * (1 - AVERAGE_WEIGHT) + took * AVERAGE_WEIGHT;
      }
      this.entriesDirty = true;
    }
  }

  /** Makes one copy. False when nothing was tried to the end, so the run says nothing about how long a copy takes. */
  private async makeCopy(job: Job, fullPath: string, settings: OfflineSettings): Promise<boolean> {
    const { file, key, controller } = job;
    const spec = OFFLINE_QUALITY_SPECS[settings.quality];

    if (file.kind === "image") {
      const result = await prepareImage(fullPath, file.size, spec);
      if (controller.signal.aborted) return false;
      if (result === null || result.kind === "pass") {
        // null: sharp did not load, so the original goes out for now without remembering that choice.
        await this.cache.recordPass(key, file.size, passExt(file.filename, result?.contentType), result !== null);
      } else {
        await this.cache.writeBytes(key, result.ext, result.bytes);
      }
      await clearOfflineFailure(key);
      return true;
    }

    const exe = await findFfmpeg();
    if (!exe) {
      this.noFfmpeg = true;
      return false;
    }
    const result = await prepareVideo({
      exe,
      sourcePath: fullPath,
      sourceSize: file.size,
      fileName: file.filename,
      outputPath: this.cache.pathFor(key, "mp4"),
      spec,
      gpu: await detectGpuEncoder(exe),
      gpuAllVideos: settings.gpuAllVideos,
      threads: Math.max(1, Math.floor(cpus().length / 2)),
      signal: controller.signal,
      onProgress: (fraction) => {
        job.percent = fraction;
      },
    });
    if (result.kind === "aborted") return false;
    if (result.kind === "pass") await this.cache.recordPass(key, file.size, "mp4");
    else if (result.kind === "file") await this.cache.recordFile(key, "mp4");
    else {
      // A timeout or an ffmpeg error counts as an attempt; the file is tried again later and given up on after a few.
      if (await sourceUnchanged(fullPath, file)) await recordOfflineFailure(key);
      if (result.kind === "failed") console.error(`grabberX: no offline copy of ${file.id}: ${result.reason}`);
      return true;
    }
    await clearOfflineFailure(key);
    return true;
  }

  /** Builds the small thumbnails the phone shows, ahead of the phone asking, so a first sync finds them ready. */
  private async thumbLane(): Promise<void> {
    while (this.running) {
      try {
        const settings = await getOfflineSettings();
        await this.refreshPlan(settings);
        // A pass leaves out what is paused, so pausing or resuming calls for a new one.
        const scan = `${this.filesGeneration}:${settings.pauseImages}:${settings.pauseVideos}`;
        if (!settings.enabled || this.thumbsScanned === scan) {
          await this.sleepOrWake(IDLE_MS);
          continue;
        }
        const done = await this.makeThumbnails(settings);
        if (done === "all") this.thumbsScanned = scan;
        else if (done === "battery") await this.sleepOrWake(BATTERY_THUMB_RECHECK_MS);
      } catch (error) {
        console.error("grabberX: the offline thumbnail lane hit a problem and carries on.", error);
        await this.sleepOrWake(CRASH_PAUSE_MS);
      }
    }
  }

  private async makeThumbnails(settings: OfflineSettings): Promise<"all" | "battery" | "relisted"> {
    const generation = this.filesGeneration;
    const { mediaRoot } = await getSettings();
    for (const file of this.ordered) {
      if (!this.running || this.filesGeneration !== generation) return "relisted";
      const stamp = `${file.id}|${file.v}`;
      if (isHeld(file.kind, settings) || this.thumbed.has(stamp)) continue;
      const path = resolvePath(mediaRoot, file);
      if (!path) continue;
      const source = { size: file.size, mtimeMs: file.mtime };
      if (!(await hasOfflineThumbnail(path, source))) {
        if (settings.onlyWhenPluggedIn && !(await isPluggedIn())) return "battery";
        // One file that can't be done must not hold back every file after it.
        await getOfflineThumbnail(path, file.kind, source).catch((error: unknown) =>
          console.error(`grabberX: no offline thumbnail of ${file.id}.`, error),
        );
        await new Promise((resolve) => setImmediate(resolve));
      }
      this.thumbed.add(stamp);
    }
    return "all";
  }

  /** The ready copy of a file in the quality the settings name, if there is one. */
  lookup(ref: CopyRef, quality: OfflineQuality): CachedCopy | undefined {
    return this.cache.get(keyOf(ref, quality));
  }

  isFailed(ref: CopyRef, quality: OfflineQuality): boolean {
    return (ref.kind === "video" && this.noFfmpeg) || hasOfflineFailure(keyOf(ref, quality));
  }

  get ffmpegMissing(): boolean {
    return this.noFfmpeg;
  }

  pause(): OfflinePause | null {
    if (this.lanePause.image === "images" && this.lanePause.video === "videos") return "all";
    return this.lanePause.image ?? this.lanePause.video;
  }

  private etaSeconds(): number | null {
    let eta = 0;
    for (const kind of ["image", "video"] as const) {
      const pending = this.tracker.current.filter((entry) => entry.kind === kind && entry.state === "pending").length;
      if (pending === 0) continue;
      const average = this.averageMs[kind];
      if (average === null) return null;
      eta = Math.max(eta, (pending * average) / (kind === "image" ? this.imageWorkers : 1) / 1000);
    }
    return Math.round(eta);
  }

  private estimate(): OfflineEstimate {
    const estimate: OfflineEstimate = { imageCount: 0, videoCount: 0, estimatedBytes: 0, readyCount: 0, readyBytes: 0, overBudget: this.overBudget };
    for (const entry of this.tracker.current) {
      if (entry.state === "failed") continue;
      estimate[entry.kind === "image" ? "imageCount" : "videoCount"] += 1;
      estimate.estimatedBytes += entry.bytes;
      if (entry.state === "ready") {
        estimate.readyCount += 1;
        estimate.readyBytes += entry.bytes;
      }
    }
    return estimate;
  }

  async getPlan(settings: OfflineSettings, since: number | null, epoch: string | null): Promise<OfflinePlanResponse> {
    await this.refreshPlan(settings);
    const view = this.tracker.since(since, epoch);
    const totals = planTotals(this.tracker.current);
    return {
      ok: true,
      enabled: settings.enabled,
      epoch: this.tracker.epoch,
      seq: this.tracker.seq,
      full: view.full,
      budgetBytes: budgetBytes(settings),
      entries: view.entries,
      removed: view.removed,
      totals,
      paused: totals.pending > 0 ? this.pause() : null,
      etaSeconds: this.etaSeconds(),
      ffmpeg: !this.noFfmpeg,
      ...(settings.includeImages ? { imagePreset: offlinePresetId("image", settings.quality) } : {}),
      ...(settings.includeVideos ? { videoPreset: offlinePresetId("video", settings.quality) } : {}),
    };
  }

  async status(): Promise<OfflineEngineStatus> {
    const settings = await getOfflineSettings();
    await this.refreshPlan(settings);
    return {
      enabled: settings.enabled,
      running: this.running,
      paused: this.pause(),
      totals: planTotals(this.tracker.current),
      working: [...this.inFlight.values()].map((job) => ({ kind: job.entry.kind, name: job.file.filename, percent: job.percent })),
      etaSeconds: this.etaSeconds(),
      cacheBytes: this.cache.bytes,
      estimate: this.estimate(),
      encoder: await getOfflineEncoderStatus(),
    };
  }
}

function createEngine(): OfflineEngine {
  const engine = new OfflineEngine();
  folderChanges.on("changed", () => engine.invalidate());
  return engine;
}

export function getOfflineEngine(): OfflineEngine {
  return globalSingleton("offline.engine", createEngine);
}

/** Starts the engine. Safe to call again. */
export function startOfflineEngine(): void {
  if (process.env.GATHER_NO_WARM === "1") return;
  getOfflineEngine().start();
}

/** Called after the offline settings are saved, so the lanes see the new values without waiting for their next poll. */
export function notifyOfflineSettingsChanged(): void {
  getOfflineEngine().invalidate();
}

export async function stopOfflineEngine(): Promise<void> {
  await getOfflineEngine().stop();
}
