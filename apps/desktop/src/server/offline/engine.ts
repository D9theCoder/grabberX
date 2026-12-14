import "server-only";
import type { ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { cpus } from "node:os";
import { join } from "node:path";
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import { OFFLINE_QUALITY_SPECS, offlinePresetId } from "@grabberx/shared/lib/offline";
import type {
  OfflineEncoderStatus,
  OfflineEngineStatus,
  OfflineEstimate,
  OfflineIndexFile,
  OfflinePause,
  OfflinePlanEntry,
  OfflinePlanResponse,
  OfflineQuality,
  OfflineQualitySpec,
  OfflineSettings,
} from "@grabberx/shared/lib/offline";
import { DerivativeCache, getDerivativeCache, offlineCopyKey } from "@/server/offline/cache";
import type { CachedCopy } from "@/server/offline/cache";
import { clearOfflineFailure, hasOfflineFailure, loadOfflineFailures, offlineRetryAt, recordOfflineFailure } from "@/server/offline/failures";
import type { RecordFailureOptions } from "@/server/offline/failures";
import { detectGpuEncoder, getOfflineEncoderStatus, killTree } from "@/server/offline/ffmpeg";
import type { GpuCodec } from "@/server/offline/ffmpeg";
import { prepareImage } from "@/server/offline/images";
import type { ImageResult } from "@/server/offline/images";
import { getOfflineIndexSnapshot } from "@/server/offline/index";
import type { CopyOutcome } from "@/server/offline/plan";
import { buildOfflinePlan, comparePlanOrder, pathInAccount, PlanTracker, planTotals } from "@/server/offline/plan";
import { isPluggedIn } from "@/server/offline/power";
import { getOfflineSettings } from "@/server/offline/settings";
import { getOfflineThumbnail, hasOfflineThumbnail, isGalleryDlRunActive } from "@/server/offline/thumbs";
import { prepareVideo } from "@/server/offline/videos";
import type { PrepareVideoOptions, VideoResult } from "@/server/offline/videos";
import { resolveAccountDir } from "@/server/paths";
import { getSettings } from "@/server/store";
import { findFfmpeg } from "@/server/video-poster";
import { folderChanges } from "@/server/warm-signal";

const PAUSE_POLL_MS = 5_000;
const IDLE_MS = 30_000;
const BATTERY_THUMB_RECHECK_MS = 30_000;
const FFMPEG_RECHECK_MS = 5 * 60_000;
const STALE_SKIP_MS = 10 * 60_000;
const AVERAGE_WEIGHT = 0.3;
const CRASH_PAUSE_MS = 2_000;
const MEDIA_ROOT_TTL_MS = 5_000;

export interface EngineDeps {
  settings: () => Promise<OfflineSettings>;
  snapshot: (settings: OfflineSettings) => Promise<{ files: OfflineIndexFile[] }>;
  /** The file's path on disk, or null when it cannot be resolved inside its account. */
  resolvePath: (account: string, relPath: string) => Promise<string | null>;
  cache: DerivativeCache;
  ffmpeg: () => Promise<string | null>;
  gpu: (exe: string) => Promise<GpuCodec | null>;
  encoderStatus: () => Promise<OfflineEncoderStatus>;
  prepareImage: (path: string, size: number, spec: OfflineQualitySpec) => Promise<ImageResult | null>;
  prepareVideo: (options: PrepareVideoOptions) => Promise<VideoResult>;
  thumbs: {
    has: (path: string, file: OfflineIndexFile) => Promise<boolean>;
    make: (path: string, file: OfflineIndexFile) => Promise<void>;
  };
  failures: {
    load: () => Promise<void>;
    has: (key: string) => boolean;
    retryAt: (key: string) => number;
    record: (key: string, options?: RecordFailureOptions) => Promise<void>;
    clear: (key: string) => Promise<void>;
  };
  isDownloadActive: () => boolean;
  isPluggedIn: () => Promise<boolean>;
  now: () => number;
  cpuCount: number;
  /** How long a lane waits for news before looking at the library again by itself. */
  idleMs?: number;
}

interface Job {
  entry: OfflinePlanEntry;
  file: OfflineIndexFile;
  key: string;
  quality: OfflineQuality;
  controller: AbortController;
  percent: number | null;
}

const NO_FILES: OfflineIndexFile[] = [];

function isHeld(kind: MediaKind, settings: OfflineSettings): boolean {
  return kind === "image" ? settings.pauseImages : settings.pauseVideos;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function passExt(kind: MediaKind, name: string, contentType?: string): string {
  if (kind === "video") return "mp4";
  if (contentType === "image/png") return "png";
  if (contentType === "image/webp") return "webp";
  if (contentType === "image/jpeg") return "jpeg";
  const ext = extensionOf(name);
  return ext === "png" || ext === "webp" ? ext : "jpeg";
}

function copyKey(account: string, relPath: string, v: string, kind: MediaKind, quality: OfflineQuality): string {
  return offlineCopyKey(account, relPath, v, offlinePresetId(kind, quality));
}

// The plan is rebuilt after every copy and asks for each listed file's key; hashing them all again holds up the
// server for as long as the copies keep finishing.
const listedKeys = new WeakMap<OfflineIndexFile, { quality: OfflineQuality; key: string }>();

function listedKey(file: OfflineIndexFile, quality: OfflineQuality): string {
  const known = listedKeys.get(file);
  if (known?.quality === quality) return known.key;
  const key = copyKey(file.account, pathInAccount(file), file.v, file.kind, quality);
  listedKeys.set(file, { quality, key });
  return key;
}

/**
 * Makes the offline copies for as long as the feature is on, without anyone asking: the files the plan lists
 * (newest first, within the phone's budget) that have no copy yet. Images and videos run in separate lanes, so a long
 * video never holds the pictures back. Nothing ends a lane but `stop()`; every problem is a pause, a retry or a note.
 */
export class OfflineEngine {
  readonly tracker = new PlanTracker();
  private running = false;
  private loop: Promise<void> | null = null;
  /** The library or the settings changed: list the files again. */
  private filesDirty = true;
  /** A copy changed: rebuild the plan from the files already listed. */
  private entriesDirty = true;
  private filesGeneration = 0;
  private thumbsScanned = "";
  /** Files whose thumbnail was seen, so a new listing only looks up what it added or changed. */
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
  private ffmpegCheckedAt = 0;
  private overBudget = false;
  private readonly imageWorkers: number;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: EngineDeps) {
    this.imageWorkers = deps.cpuCount <= 4 ? 1 : 2;
    this.unsubscribe = deps.cache.onChange(() => {
      this.entriesDirty = true;
    });
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = Promise.all([this.lane("image", this.imageWorkers), this.lane("video", 1), this.thumbLane()]).then(() => undefined);
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const job of this.inFlight.values()) job.controller.abort();
    this.wake();
    await this.loop;
    this.loop = null;
  }

  dispose(): void {
    this.unsubscribe();
  }

  /** Something changed that the lanes should look at now: new files, new settings, a phone's request. */
  wake(): void {
    const waiting = [...this.waiters];
    this.waiters.clear();
    for (const resolve of waiting) resolve();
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
      if (!this.running) {
        resolve(false);
        return;
      }
      const wake = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        resolve(false);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(wake);
        resolve(true);
      }, ms);
      this.waiters.add(wake);
    });
  }

  private async checkFfmpeg(): Promise<void> {
    const now = this.deps.now();
    if (this.ffmpegCheckedAt > 0 && now - this.ffmpegCheckedAt < FFMPEG_RECHECK_MS) return;
    this.ffmpegCheckedAt = now;
    this.noFfmpeg = (await this.deps.ffmpeg()) === null;
  }

  private copyOf(file: OfflineIndexFile, quality: OfflineQuality): CopyOutcome {
    const key = listedKey(file, quality);
    const copy = this.deps.cache.get(key);
    if (copy) return { state: "ready", bytes: copy.size };
    if (file.kind === "video" && this.noFfmpeg) return { state: "failed" };
    if (this.deps.failures.has(key)) return { state: "failed" };
    return { state: "pending" };
  }

  private settingsKey(settings: OfflineSettings): string {
    return JSON.stringify([
      settings.enabled,
      settings.accounts,
      settings.includeImages,
      settings.includeVideos,
      settings.selection,
      settings.newestCount,
      settings.quality,
      settings.phoneBudgetMB,
      settings.pcCacheMB,
      settings.pauseImages,
      settings.pauseVideos,
    ]);
  }

  private budgetBytes(settings: OfflineSettings): number {
    return Math.min(settings.phoneBudgetMB, settings.pcCacheMB) * 1024 * 1024;
  }

  /**
   * Brings the plan up to date when anything it depends on changed. Callers that arrive meanwhile share the work.
   * A computation clears the "changed" flags when it starts, so while one is running they say nothing about the plan:
   * a caller that trusted them would read the old plan, find no work, and sleep through the news.
   */
  async refreshPlan(settings: OfflineSettings): Promise<void> {
    const key = this.settingsKey(settings);
    for (;;) {
      if (this.refreshing) {
        await this.refreshing;
        continue;
      }
      if (key === this.planKey && !this.filesDirty && !this.entriesDirty) return;
      this.refreshing = this.compute(settings, key).finally(() => {
        this.refreshing = null;
      });
      await this.refreshing;
      return;
    }
  }

  private async compute(settings: OfflineSettings, key: string): Promise<void> {
    await Promise.all([this.deps.cache.load(), this.deps.failures.load(), this.checkFfmpeg()]);
    const relist = this.filesDirty || key !== this.planKey;
    if (relist) {
      this.filesDirty = false;
      const listed = settings.enabled ? (await this.deps.snapshot(settings)).files : NO_FILES;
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
      const kindOn = job.file.kind === "image" ? settings.includeImages : settings.includeVideos;
      if (!settings.enabled || !kindOn || isHeld(job.file.kind, settings) || job.quality !== settings.quality) job.controller.abort();
    }

    const entries = settings.enabled
      ? buildOfflinePlan({
          files: this.ordered,
          sorted: true,
          quality: settings.quality,
          budgetBytes: this.budgetBytes(settings),
          copyOf: (file) => this.copyOf(file, settings.quality),
        })
      : [];
    this.overBudget = entries.length < this.ordered.length;
    this.tracker.update(entries);

    // What the plan does not keep (an old quality, a removed file) is dropped, and the cache stays under its limit.
    const limit = settings.pcCacheMB * 1024 * 1024;
    if (relist || this.deps.cache.bytes > limit) {
      const keep = new Set<string>();
      for (const entry of entries) {
        keep.add(listedKey(this.files.get(entry.id)!, settings.quality));
      }
      await this.deps.cache.prune(limit, keep);
    }
  }

  private nextJob(kind: MediaKind, settings: OfflineSettings): Job | null {
    const now = this.deps.now();
    const eligible = (entry: OfflinePlanEntry): boolean => {
      if (entry.kind !== kind || entry.state !== "pending" || this.inFlight.has(entry.id)) return false;
      if ((this.skipUntil.get(entry.id) ?? 0) > now) return false;
      return this.deps.failures.retryAt(copyKey(entry.account, entry.path, entry.v, entry.kind, settings.quality)) <= now;
    };
    const entries = this.tracker.current;
    let chosen: OfflinePlanEntry | undefined;
    if (this.priority.size > 0) {
      chosen = entries.find((entry) => this.priority.has(entry.id) && eligible(entry));
      const pending = new Set(entries.filter((entry) => entry.state === "pending").map((entry) => entry.id));
      for (const id of [...this.priority]) if (!pending.has(id)) this.priority.delete(id);
    }
    chosen ??= entries.find(eligible);
    if (!chosen) return null;
    const file = this.files.get(chosen.id);
    if (!file) return null;
    const job: Job = {
      entry: chosen,
      file,
      key: copyKey(chosen.account, chosen.path, chosen.v, chosen.kind, settings.quality),
      quality: settings.quality,
      controller: new AbortController(),
      percent: null,
    };
    this.inFlight.set(chosen.id, job);
    return job;
  }

  private async pauseReason(kind: MediaKind, settings: OfflineSettings): Promise<OfflinePause | null> {
    if (isHeld(kind, settings)) return kind === "image" ? "images" : "videos";
    if (settings.onlyWhenPluggedIn && !(await this.deps.isPluggedIn().catch(() => true))) return "battery";
    if (kind === "video" && this.deps.isDownloadActive()) return "download";
    return null;
  }

  /**
   * Waits for work. The folder-change signal can be missed when the server loads two copies of a module, so the image
   * lane also looks at the library again each time its wait runs out; the listing is cached, so that is cheap.
   * Being woken is not a reason to look again: whoever woke it says what changed.
   */
  private async idle(kind: MediaKind): Promise<void> {
    const timedOut = await this.sleepOrWake(this.deps.idleMs ?? IDLE_MS);
    if (kind === "image" && timedOut) this.filesDirty = true;
  }

  private async lane(kind: MediaKind, workers: number): Promise<void> {
    await Promise.all(Array.from({ length: workers }, () => this.worker(kind)));
  }

  private async worker(kind: MediaKind): Promise<void> {
    while (this.running) {
      try {
        const settings = await this.deps.settings();
        await this.refreshPlan(settings);
        const wanted = settings.enabled && (kind === "image" ? settings.includeImages : settings.includeVideos);
        if (!wanted) {
          this.lanePause[kind] = null;
          await this.idle(kind);
          continue;
        }
        const pause = await this.pauseReason(kind, settings);
        this.lanePause[kind] = pause;
        if (pause) {
          await this.sleepOrWake(PAUSE_POLL_MS);
          continue;
        }
        const job = this.nextJob(kind, settings);
        if (!job) {
          await this.idle(kind);
          continue;
        }
        await this.runJob(job, settings);
      } catch (error) {
        // A lane that stops is a feature that quietly stops working, so wait a moment and go on.
        console.error(`grabberX: the offline ${kind} lane hit a problem and carries on.`, error);
        await this.sleepOrWake(CRASH_PAUSE_MS);
      }
    }
  }

  private async sourceUnchanged(path: string, file: OfflineIndexFile): Promise<boolean> {
    const info = await stat(path).catch(() => null);
    return info !== null && info.size === file.size && Math.floor(info.mtimeMs) === file.mtime;
  }

  private async runJob(job: Job, settings: OfflineSettings): Promise<void> {
    const { file, key, controller } = job;
    const started = this.deps.now();
    let fullPath: string | null = null;
    let counted = true;
    try {
      fullPath = await this.deps.resolvePath(file.account, pathInAccount(file));
      if (!fullPath || !(await this.sourceUnchanged(fullPath, file))) {
        // The listing is stale: the file moved or changed since it was listed. Leave it alone until the next listing.
        counted = false;
        this.skipUntil.set(file.id, this.deps.now() + STALE_SKIP_MS);
        this.filesDirty = true;
        return;
      }
      const spec = OFFLINE_QUALITY_SPECS[settings.quality];

      if (file.kind === "image") {
        const result = await this.deps.prepareImage(fullPath, file.size, spec);
        if (controller.signal.aborted) {
          counted = false;
          return;
        }
        if (result === null || result.kind === "pass") {
          // null: sharp did not load, so the original goes out for now without remembering that choice.
          await this.deps.cache.recordPass(key, file.size, passExt("image", file.filename, result?.contentType), result !== null);
        } else {
          await this.deps.cache.writeBytes(key, result.ext, result.bytes);
        }
        await this.deps.failures.clear(key);
        return;
      }

      const exe = await this.deps.ffmpeg();
      if (!exe) {
        counted = false;
        this.noFfmpeg = true;
        this.ffmpegCheckedAt = this.deps.now();
        return;
      }
      this.noFfmpeg = false;
      const result = await this.deps.prepareVideo({
        exe,
        sourcePath: fullPath,
        sourceSize: file.size,
        fileName: file.filename,
        outputPath: this.deps.cache.pathFor(key, "mp4"),
        spec,
        gpu: await this.deps.gpu(exe),
        gpuAllVideos: settings.gpuAllVideos,
        threads: Math.max(1, Math.floor(this.deps.cpuCount / 2)),
        signal: controller.signal,
        onChild: (child: ChildProcess | null) => {
          if (child && controller.signal.aborted) killTree(child);
        },
        onProgress: (fraction) => {
          job.percent = fraction;
        },
      });
      if (result.kind === "aborted") {
        counted = false;
      } else if (result.kind === "pass") {
        await this.deps.cache.recordPass(key, file.size, passExt("video", file.filename));
        await this.deps.failures.clear(key);
      } else if (result.kind === "file") {
        await this.deps.cache.recordFile(key, "mp4");
        await this.deps.failures.clear(key);
      } else {
        // A timeout or an ffmpeg error counts as an attempt; the file is tried again later and given up on after a few.
        if (await this.sourceUnchanged(fullPath, file)) await this.deps.failures.record(key);
        if (result.kind === "failed") console.error(`grabberX: no offline copy of ${file.id}: ${result.reason}`);
      }
    } catch (error) {
      if (controller.signal.aborted) {
        counted = false;
        return;
      }
      // A system error (a locked file, a full disk) says nothing about the file; an error from the decoder does.
      const system = (error as NodeJS.ErrnoException).code !== undefined;
      // A still picture the decoder rejects will be rejected again, so it is not retried; a video may fail for a passing reason.
      if (!system && fullPath !== null && (await this.sourceUnchanged(fullPath, file))) {
        await this.deps.failures.record(key, { settled: file.kind === "image" });
      }
      console.error(`grabberX: could not make the offline copy of ${file.id}.`, error);
    } finally {
      this.inFlight.delete(file.id);
      this.priority.delete(file.id);
      if (counted) {
        const took = this.deps.now() - started;
        const previous = this.averageMs[file.kind];
        this.averageMs[file.kind] = previous === null ? took : previous * (1 - AVERAGE_WEIGHT) + took * AVERAGE_WEIGHT;
      }
      this.entriesDirty = true;
    }
  }

  /** Builds the small thumbnails the phone shows, ahead of the phone asking, so a first sync finds them ready. */
  private async thumbLane(): Promise<void> {
    while (this.running) {
      try {
        const settings = await this.deps.settings();
        await this.refreshPlan(settings);
        // A pass leaves out what is paused, so pausing or resuming calls for a new one.
        const scan = `${this.filesGeneration}:${settings.pauseImages}:${settings.pauseVideos}`;
        if (!settings.enabled || this.thumbsScanned === scan) {
          await this.sleepOrWake(this.deps.idleMs ?? IDLE_MS);
          continue;
        }
        const generation = this.filesGeneration;
        let completed = true;
        for (const file of this.ordered) {
          if (!this.running || this.filesDirty || this.filesGeneration !== generation) {
            completed = false;
            break;
          }
          const stamp = `${file.id}|${file.v}`;
          if (isHeld(file.kind, settings) || this.thumbed.has(stamp)) continue;
          const path = await this.deps.resolvePath(file.account, pathInAccount(file));
          if (!path) continue;
          if (await this.deps.thumbs.has(path, file)) {
            this.thumbed.add(stamp);
            continue;
          }
          if (settings.onlyWhenPluggedIn && !(await this.deps.isPluggedIn().catch(() => true))) {
            completed = false;
            break;
          }
          await this.deps.thumbs.make(path, file);
          await new Promise((resolve) => setImmediate(resolve));
        }
        if (completed) this.thumbsScanned = scan;
        else await this.sleepOrWake(BATTERY_THUMB_RECHECK_MS);
      } catch (error) {
        console.error("grabberX: the offline thumbnail lane hit a problem and carries on.", error);
        await this.sleepOrWake(CRASH_PAUSE_MS);
      }
    }
  }

  /** The ready copy of a file in the quality the settings name, if there is one. */
  lookup(ref: { account: string; path: string; v: string; kind: MediaKind }, quality: OfflineQuality): CachedCopy | undefined {
    return this.deps.cache.get(copyKey(ref.account, ref.path, ref.v, ref.kind, quality));
  }

  isFailed(ref: { account: string; path: string; v: string; kind: MediaKind }, quality: OfflineQuality): boolean {
    return (
      (ref.kind === "video" && this.noFfmpeg) ||
      this.deps.failures.has(copyKey(ref.account, ref.path, ref.v, ref.kind, quality))
    );
  }

  /** The copies are read from a folder; the cache loads it before the first answer. */
  async ready(): Promise<void> {
    await Promise.all([this.deps.cache.load(), this.deps.failures.load(), this.checkFfmpeg()]);
  }

  get ffmpegMissing(): boolean {
    return this.noFfmpeg;
  }

  pause(): OfflinePause | null {
    if (this.lanePause.image === "images" && this.lanePause.video === "videos") return "all";
    return this.lanePause.image ?? this.lanePause.video;
  }

  etaSeconds(): number | null {
    if (planTotals(this.tracker.current).pending === 0) return 0;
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

  estimate(): OfflineEstimate {
    const estimate: OfflineEstimate = { imageCount: 0, videoCount: 0, estimatedBytes: 0, readyCount: 0, readyBytes: 0, overBudget: this.overBudget };
    for (const entry of this.tracker.current) {
      if (entry.state === "failed") continue;
      if (entry.kind === "image") estimate.imageCount += 1;
      else estimate.videoCount += 1;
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
      budgetBytes: this.budgetBytes(settings),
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
    const settings = await this.deps.settings();
    await this.refreshPlan(settings);
    return {
      enabled: settings.enabled,
      running: this.running,
      paused: this.pause(),
      totals: planTotals(this.tracker.current),
      working: [...this.inFlight.values()].map((job) => ({ kind: job.entry.kind, name: job.file.filename, percent: job.percent })),
      etaSeconds: this.etaSeconds(),
      cacheBytes: this.deps.cache.bytes,
      estimate: this.estimate(),
      encoder: await this.deps.encoderStatus(),
    };
  }
}

/** The real thing, for the app and for tests that want real files and a real listing; `overrides` replaces parts of it. */
export function defaultEngineDeps(overrides: Partial<EngineDeps> = {}): EngineDeps {
  let root: { at: number; value: string } | null = null;
  const mediaRoot = async (): Promise<string> => {
    const now = Date.now();
    if (!root || now - root.at > MEDIA_ROOT_TTL_MS) root = { at: now, value: (await getSettings()).mediaRoot };
    return root.value;
  };
  return {
    settings: getOfflineSettings,
    snapshot: (settings) => getOfflineIndexSnapshot(settings),
    resolvePath: async (account, relPath) => {
      try {
        return join(resolveAccountDir(await mediaRoot(), account), ...relPath.split("/"));
      } catch {
        return null;
      }
    },
    cache: getDerivativeCache(),
    ffmpeg: findFfmpeg,
    gpu: detectGpuEncoder,
    encoderStatus: getOfflineEncoderStatus,
    prepareImage,
    prepareVideo,
    thumbs: {
      has: (path, file) => hasOfflineThumbnail(path, { size: file.size, mtimeMs: file.mtime }),
      make: async (path, file) => {
        await getOfflineThumbnail(path, file.kind, { size: file.size, mtimeMs: file.mtime });
      },
    },
    failures: {
      load: loadOfflineFailures,
      has: (key) => hasOfflineFailure(key),
      retryAt: offlineRetryAt,
      record: (key, options) => recordOfflineFailure(key, Date.now(), options),
      clear: clearOfflineFailure,
    },
    isDownloadActive: isGalleryDlRunActive,
    isPluggedIn: () => isPluggedIn(),
    now: () => Date.now(),
    cpuCount: cpus().length,
    ...overrides,
  };
}

interface EngineHolder {
  engine: OfflineEngine;
  subscribed: boolean;
}

const ENGINE_KEY = Symbol.for("gather.offline.engine");

function holder(): EngineHolder {
  const store = globalThis as unknown as Record<symbol, EngineHolder | undefined>;
  return (store[ENGINE_KEY] ??= { engine: new OfflineEngine(defaultEngineDeps()), subscribed: false });
}

export function getOfflineEngine(): OfflineEngine {
  return holder().engine;
}

/** Starts the engine and keeps it informed of library changes. Safe to call again. */
export function startOfflineEngine(): void {
  if (process.env.GATHER_NO_WARM === "1") return;
  const state = holder();
  if (!state.subscribed) {
    state.subscribed = true;
    folderChanges.on("changed", () => state.engine.invalidate());
  }
  state.engine.start();
}

/** Called after the offline settings are saved, so the lanes see the new values without waiting for their next poll. */
export function notifyOfflineSettingsChanged(): void {
  getOfflineEngine().invalidate();
}

export async function stopOfflineEngine(): Promise<void> {
  await getOfflineEngine().stop();
}

/** For tests: stops the engine and forgets it, so the next one starts from nothing. */
export async function resetOfflineEngine(): Promise<void> {
  const store = globalThis as unknown as Record<symbol, EngineHolder | undefined>;
  const state = store[ENGINE_KEY];
  if (!state) return;
  await state.engine.stop();
  state.engine.dispose();
  delete store[ENGINE_KEY];
}
