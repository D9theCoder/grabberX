import "server-only";
import { stat } from "node:fs/promises";
import { cpus } from "node:os";
import { join } from "node:path";
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import { copyRefusal, DEFAULT_PLAN_TIER, effectiveAccountRule, OFFLINE_QUALITY_SPECS, offlinePresetId, planTierOf } from "@grabberx/shared/lib/offline";
import type {
  OfflineEngineStatus,
  OfflineEstimate,
  OfflineIndexAccount,
  OfflineIndexFile,
  OfflinePause,
  OfflinePlanEntry,
  OfflinePlanResponse,
  OfflineQuality,
  OfflineSettings,
} from "@grabberx/shared/lib/offline";
import { getDerivativeCache, offlineCopyKey } from "@/server/offline/cache";
import type { CachedCopy } from "@/server/offline/cache";
import { clearAllOfflineFailures, clearOfflineFailure, hasOfflineFailure, loadOfflineFailures, offlineRetryAt, recordOfflineFailure } from "@/server/offline/failures";
import { detectGpuEncoder, getOfflineEncoderStatus } from "@/server/offline/ffmpeg";
import { prepareImage } from "@/server/offline/images";
import { getOfflineIndexSnapshot, relistAccount } from "@/server/offline/index";
import { buildOfflinePlan, comparePlanFiles, comparePlanOrder, pathInAccount, PlanTracker, planTotals } from "@/server/offline/plan";
import type { CopyOutcome, PlanFile, SkippedCounts } from "@/server/offline/plan";
import { isPluggedIn } from "@/server/offline/power";
import { getOfflineSettings } from "@/server/offline/settings";
import { getOfflineThumbnail, hasOfflineThumbnail, isGalleryDlRunActive } from "@/server/offline/thumbs";
import { prepareVideo } from "@/server/offline/videos";
import { resolveAccountDir } from "@/server/paths";
import { globalSingleton } from "@/server/singleton";
import { postKeyOf } from "@grabberx/shared/lib/gallery";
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
/** Lanes started; the settings say how many of them work. */
const MAX_LANES: Record<MediaKind, number> = { image: 8, video: 4 };
const UP_NEXT = 8;
const NO_SKIPS: SkippedCounts = { size: 0, length: 0, favorites: 0, account: 0, budget: 0 };

/** How many files a person picked on a phone are prepared at once, beside the lanes of the plan. */
const ASKED_LANES: Record<MediaKind, number> = { image: 2, video: 1 };
/** How long such a copy is safe from being cleared after the phone last asked for it. */
const ASKED_KEPT_MS = 60 * 60_000;

interface Job {
  /** Asked for by a person, so what the plan says about the file doesn't stop it. */
  asked: boolean;
  file: OfflineIndexFile;
  key: string;
  quality: OfflineQuality;
  controller: AbortController;
  percent: number | null;
}

interface Asked {
  file: OfflineIndexFile;
  quality: OfflineQuality;
  settled: Promise<void>;
  settle: () => void;
}

interface CopyRef {
  account: string;
  path: string;
  v: string;
  kind: MediaKind;
}

const NO_FILES: OfflineIndexFile[] = [];

const isHeld = (kind: MediaKind, settings: OfflineSettings) => (kind === "image" ? settings.pauseImages : settings.pauseVideos);
/** The part of the limit asked copies may use when the plan's copies fill it. */
const ASKED_SHARE = 0.1;

/**
 * The copies a phone asked for lately that stay in the cache beside the plan's: newest first, and only in the room
 * the plan's copies leave under the limit, so a large album opened on a phone can't push the cache far past it. With a
 * full plan they still get a small share, and the newest one always stays: one dropped as soon as it is made would
 * never reach the phone, which would ask for it again and again.
 */
export function askedToKeep(
  askedAt: ReadonlyMap<string, number>,
  planned: ReadonlySet<string>,
  bytesOf: (key: string) => number,
  limitBytes: number,
): string[] {
  let room = Math.max(limitBytes * ASKED_SHARE, limitBytes - [...planned].reduce((total, key) => total + bytesOf(key), 0));
  const kept: string[] = [];
  for (const [key] of [...askedAt].sort((a, b) => b[1] - a[1])) {
    if (planned.has(key)) continue;
    const bytes = bytesOf(key);
    if (bytes === 0 || (bytes > room && kept.length > 0)) continue;
    room -= bytes;
    kept.push(key);
  }
  return kept;
}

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
  return ext === "png" || ext === "webp" || ext === "gif" ? ext : "jpeg";
}

/** The type an original video goes out with, when the quality says to send files as they are. */
function videoExt(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "webm" || ext === "mov" ? ext : "mp4";
}

/** What decides each listed file's place and copy; the plan files are worked out again only when it changes. */
function planShapeKey(settings: OfflineSettings): string {
  const { quality, favorites, order, maxFileMB, maxVideoMinutes, accountRules } = settings;
  return JSON.stringify([quality, favorites, order, maxFileMB, maxVideoMinutes, accountRules]);
}

/** Favorite post keys of each listed account, with the site that turns a file name into its post key. */
function favoritesOf(accounts: readonly OfflineIndexAccount[]): Map<string, { site: OfflineIndexAccount["site"]; keys: Set<string> }> {
  return new Map(accounts.map((account) => [account.folder.toLowerCase(), { site: account.site, keys: new Set(account.favorites ?? []) }]));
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
  private listedAccounts: readonly OfflineIndexAccount[] = [];
  private ordered: OfflineIndexFile[] = [];
  /** The listed files in the order the room goes, with what decides their copies. */
  private planFiles: PlanFile[] = [];
  private planFileById = new Map<string, PlanFile>();
  private planShape = "";
  private skipped: SkippedCounts = NO_SKIPS;
  private readonly inFlight = new Map<string, Job>();
  private readonly priority = new Set<string>();
  /** Copies asked for by name that are waiting or being made, and when each was last asked for, by copy key. */
  private readonly asked = new Map<string, Asked>();
  private readonly askedAt = new Map<string, number>();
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
    const lanes = (["image", "video"] as const).flatMap((kind) => Array.from({ length: MAX_LANES[kind] }, (_, index) => this.worker(kind, index)));
    const askedLanes = (["image", "video"] as const).flatMap((kind) => Array.from({ length: ASKED_LANES[kind] }, () => this.askedLane(kind)));
    this.loop = Promise.all([...lanes, ...askedLanes, this.thumbLane()]);
  }

  /** How many lanes of a kind work: the settings' number, or for pictures by the processor when it is 0. */
  private laneCount(kind: MediaKind, settings: OfflineSettings): number {
    if (kind === "video") return Math.min(MAX_LANES.video, settings.videoWorkers);
    return Math.min(MAX_LANES.image, settings.imageWorkers || this.imageWorkers);
  }

  /** Forgets every copy given up on and every file left alone for a while, so they are all tried again now. */
  async retryFailed(): Promise<void> {
    await clearAllOfflineFailures();
    this.skipUntil.clear();
    this.entriesDirty = true;
    this.wake();
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const job of this.inFlight.values()) job.controller.abort();
    for (const asked of this.asked.values()) asked.settle();
    this.asked.clear();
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
    // A file sent as it is needs no converter.
    if ((file.kind === "video" && this.noFfmpeg && !OFFLINE_QUALITY_SPECS[quality].keep) || hasOfflineFailure(key)) return { state: "failed" };
    return { state: "pending" };
  }

  /** Each listed file with its account's rule applied, in the order the room goes. */
  private shapePlan(settings: OfflineSettings): void {
    const favorites = favoritesOf(this.listedAccounts);
    const rules = new Map<string, ReturnType<typeof effectiveAccountRule>>();
    const ruleOf = (account: string) => {
      const key = account.toLowerCase();
      let rule = rules.get(key);
      if (!rule) rules.set(key, (rule = effectiveAccountRule(settings, account)));
      return rule;
    };
    const planFiles = this.ordered.map((file): PlanFile => {
      const rule = ruleOf(file.account);
      const marks = favorites.get(file.account.toLowerCase());
      const favorite = marks !== undefined && marks.keys.size > 0 && marks.keys.has(postKeyOf({ name: file.filename, path: pathInAccount(file) }, marks.site));
      const tier = planTierOf(settings, rule, favorite);
      return {
        file,
        quality: rule.quality,
        ...(rule.quality !== settings.quality ? { preset: offlinePresetId(file.kind, rule.quality) } : {}),
        tier,
        accountBudget: rule.budgetBytes,
        refusal: copyRefusal(settings, rule, file, favorite),
      };
    });
    // `ordered` is newest first already, and a plain newest-first plan with no tiers needs no second sort.
    const reorder = settings.order !== "newest" || planFiles.some((planned) => planned.tier !== DEFAULT_PLAN_TIER);
    this.planFiles = reorder ? planFiles.sort(comparePlanFiles(settings.order)) : planFiles;
    this.planFileById = new Map(this.planFiles.map((planned) => [planned.file.id, planned]));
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
      const snapshot = settings.enabled ? await getOfflineIndexSnapshot(settings) : null;
      const listed = snapshot?.files ?? NO_FILES;
      // The listing is cached until a folder changes, so the same array means nothing new: skip the sort.
      if (listed !== this.listed) {
        this.listed = listed;
        this.listedAccounts = snapshot?.accounts ?? [];
        this.ordered = [...listed].sort(comparePlanOrder);
        this.filesGeneration += 1;
      }
    }
    const shape = `${this.filesGeneration}|${planShapeKey(settings)}`;
    if (shape !== this.planShape) {
      this.shapePlan(settings);
      this.planShape = shape;
    }
    this.entriesDirty = false;
    this.planKey = key;

    for (const job of this.inFlight.values()) {
      if (job.asked) continue;
      const planned = this.planFileById.get(job.file.id);
      if (!planned || planned.refusal || isHeld(job.file.kind, settings) || job.quality !== planned.quality) job.controller.abort();
    }

    const built = settings.enabled
      ? buildOfflinePlan({ files: this.planFiles, budgetBytes: budgetBytes(settings), copyOf: (planned) => this.copyOf(planned.file, planned.quality) })
      : { entries: [], skipped: NO_SKIPS };
    const { entries } = built;
    this.skipped = built.skipped;
    this.overBudget = built.skipped.budget > 0;
    this.tracker.update(entries);

    // What the plan does not keep (an old quality, a removed file) is dropped, and the cache stays under its limit.
    const limit = settings.pcCacheMB * 1024 * 1024;
    if (relist || this.cache.bytes > limit) {
      const keep = new Set(entries.map((entry) => {
        const planned = this.planFileById.get(entry.id)!;
        return listedKey(planned.file, planned.quality);
      }));
      const onDisk = (key: string) => {
        const copy = this.cache.get(key);
        return copy?.kind === "file" ? copy.size : 0;
      };
      const now = Date.now();
      for (const [key, at] of this.askedAt) if (now - at >= ASKED_KEPT_MS) this.askedAt.delete(key);
      for (const key of askedToKeep(this.askedAt, keep, onDisk, limit)) keep.add(key);
      await this.cache.prune(limit, keep);
    }
  }

  private nextJob(kind: MediaKind): Job | null {
    const now = Date.now();
    const eligible = (entry: OfflinePlanEntry): boolean => {
      if (entry.kind !== kind || entry.state !== "pending" || this.inFlight.has(entry.id)) return false;
      if ((this.skipUntil.get(entry.id) ?? 0) > now) return false;
      const planned = this.planFileById.get(entry.id);
      return planned !== undefined && offlineRetryAt(keyOf(entry, planned.quality)) <= now;
    };
    const entries = this.tracker.current;
    let chosen: OfflinePlanEntry | undefined;
    if (this.priority.size > 0) {
      chosen = entries.find((entry) => this.priority.has(entry.id) && eligible(entry));
      const pending = new Set(entries.filter((entry) => entry.state === "pending").map((entry) => entry.id));
      for (const id of this.priority) if (!pending.has(id)) this.priority.delete(id);
    }
    chosen ??= entries.find(eligible);
    const planned = chosen && this.planFileById.get(chosen.id);
    if (!chosen || !planned) return null;
    const job: Job = {
      asked: false,
      file: planned.file,
      key: keyOf(chosen, planned.quality),
      quality: planned.quality,
      controller: new AbortController(),
      percent: null,
    };
    this.inFlight.set(chosen.id, job);
    return job;
  }

  private async pauseReason(kind: MediaKind, settings: OfflineSettings): Promise<OfflinePause | null> {
    if (isHeld(kind, settings)) return kind === "image" ? "images" : "videos";
    if (settings.onlyWhenPluggedIn && !(await isPluggedIn())) return "battery";
    if (kind === "video" && settings.waitForDownloads && isGalleryDlRunActive()) return "download";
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

  private async worker(kind: MediaKind, index: number): Promise<void> {
    while (this.running) {
      try {
        const settings = await getOfflineSettings();
        if (index >= this.laneCount(kind, settings)) {
          // A lane the settings don't use waits for them to change, or for the engine to stop.
          await this.sleepOrWake(IDLE_MS);
          continue;
        }
        await this.refreshPlan(settings);
        const wanted = settings.enabled;
        const pause = wanted ? await this.pauseReason(kind, settings) : null;
        // Only the first lane of a kind speaks for it, so an idle extra lane doesn't hide a pause.
        if (index === 0) this.lanePause[kind] = pause;
        if (pause) {
          await this.sleepOrWake(PAUSE_POLL_MS);
          continue;
        }
        const job = wanted ? this.nextJob(kind) : null;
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
        if (fullPath) await relistAccount(resolveAccountDir((await getSettings()).mediaRoot, file.account));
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
      // A lane may be waiting for this file to be free, to make it in another quality.
      if (this.asked.size > 0) this.wake();
    }
  }

  /**
   * A copy of one file in a quality someone picked on a phone, made now if there is none. It goes ahead whether or not
   * offline copies are on, paused or waiting for power: a person is waiting for it. Waits up to `waitMs` for it.
   */
  async request(file: OfflineIndexFile, quality: OfflineQuality, waitMs: number): Promise<CachedCopy | "preparing" | "refused"> {
    await this.ready();
    const ref = { account: file.account, path: pathInAccount(file), v: file.v, kind: file.kind };
    const key = keyOf(ref, quality);
    this.askedAt.set(key, Date.now());
    const answer = () => this.cache.get(key) ?? (this.isFailed(ref, quality) ? "refused" : null);
    const known = answer();
    if (known) return known;
    if (!this.running || (this.skipUntil.get(file.id) ?? 0) > Date.now() || offlineRetryAt(key) > Date.now()) return "preparing";

    let asked = this.asked.get(key);
    if (!asked) {
      let settle = () => {};
      const settled = new Promise<void>((resolve) => (settle = resolve));
      asked = { file, quality, settled, settle };
      this.asked.set(key, asked);
      this.wake();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([asked.settled, new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))]);
    clearTimeout(timer);
    return answer() ?? "preparing";
  }

  /**
   * How long until the PC tries this copy again after it failed, in milliseconds; 0 when it is being made or only
   * waits for its turn. A phone told "preparing" can wait this long instead of asking every few seconds.
   */
  retryDelay(file: Pick<OfflineIndexFile, "id" | "account" | "folder" | "filename" | "kind" | "v">, quality: OfflineQuality): number {
    const ref = { account: file.account, path: pathInAccount(file), v: file.v, kind: file.kind };
    const now = Date.now();
    return Math.max(0, (this.skipUntil.get(file.id) ?? 0) - now, offlineRetryAt(keyOf(ref, quality)) - now);
  }

  /** The next asked copy that nothing is making yet. A plan lane may have made one meanwhile. */
  private nextAsked(kind: MediaKind): { key: string; asked: Asked } | null {
    for (const [key, asked] of this.asked) {
      if (this.cache.get(key)) {
        this.asked.delete(key);
        asked.settle();
      } else if (asked.file.kind === kind && !this.inFlight.has(asked.file.id)) return { key, asked };
    }
    return null;
  }

  private async askedLane(kind: MediaKind): Promise<void> {
    while (this.running) {
      const next = this.nextAsked(kind);
      if (!next) {
        await this.sleepOrWake(IDLE_MS);
        continue;
      }
      const { key, asked } = next;
      const { file, quality } = asked;
      const job: Job = { asked: true, file, key, quality, controller: new AbortController(), percent: null };
      this.inFlight.set(file.id, job);
      try {
        await this.runJob(job, await getOfflineSettings());
      } catch (error) {
        console.error(`grabberX: the copy of ${file.id} for a phone hit a problem.`, error);
      } finally {
        this.inFlight.delete(file.id);
        this.asked.delete(key);
        asked.settle();
      }
    }
  }

  /** Makes one copy. False when nothing was tried to the end, so the run says nothing about how long a copy takes. */
  private async makeCopy(job: Job, fullPath: string, settings: OfflineSettings): Promise<boolean> {
    const { file, key, controller } = job;
    const spec = OFFLINE_QUALITY_SPECS[job.quality];

    if (spec.keep) {
      // The quality that sends files as they are: nothing to make, only a marker that says so.
      await this.cache.recordPass(key, file.size, file.kind === "image" ? passExt(file.filename) : videoExt(file.filename));
      await clearOfflineFailure(key);
      return true;
    }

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

  /** The ready copy of a file in the quality its account's rule names, if there is one. */
  lookup(ref: CopyRef, quality: OfflineQuality): CachedCopy | undefined {
    return this.cache.get(keyOf(ref, quality));
  }

  isFailed(ref: CopyRef, quality: OfflineQuality): boolean {
    return (ref.kind === "video" && this.noFfmpeg && !OFFLINE_QUALITY_SPECS[quality].keep) || hasOfflineFailure(keyOf(ref, quality));
  }

  get ffmpegMissing(): boolean {
    return this.noFfmpeg;
  }

  pause(): OfflinePause | null {
    if (this.lanePause.image === "images" && this.lanePause.video === "videos") return "all";
    return this.lanePause.image ?? this.lanePause.video;
  }

  private etaSeconds(settings: OfflineSettings): number | null {
    let eta = 0;
    for (const kind of ["image", "video"] as const) {
      const pending = this.tracker.current.filter((entry) => entry.kind === kind && entry.state === "pending").length;
      if (pending === 0) continue;
      const average = this.averageMs[kind];
      if (average === null) return null;
      eta = Math.max(eta, (pending * average) / this.laneCount(kind, settings) / 1000);
    }
    return Math.round(eta);
  }

  /** The next few files to get a copy, in the order the lanes take them. */
  private upNext(): NonNullable<OfflineEngineStatus["upNext"]> {
    const next: NonNullable<OfflineEngineStatus["upNext"]> = [];
    for (const entry of this.tracker.current) {
      if (next.length >= UP_NEXT) break;
      if (entry.state !== "pending" || this.inFlight.has(entry.id)) continue;
      next.push({ kind: entry.kind, name: entry.path.slice(entry.path.lastIndexOf("/") + 1), account: entry.account });
    }
    return next;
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
      etaSeconds: this.etaSeconds(settings),
      ffmpeg: !this.noFfmpeg,
      // Both, whatever the settings for all accounts include: an account's rule can bring in the other kind.
      imagePreset: offlinePresetId("image", settings.quality),
      videoPreset: offlinePresetId("video", settings.quality),
      order: settings.order,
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
      working: [...this.inFlight.values()].map((job) => ({ kind: job.file.kind, name: job.file.filename, percent: job.percent })),
      etaSeconds: this.etaSeconds(settings),
      cacheBytes: this.cache.bytes,
      estimate: this.estimate(),
      encoder: await getOfflineEncoderStatus(),
      upNext: this.upNext(),
      skipped: this.skipped,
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
