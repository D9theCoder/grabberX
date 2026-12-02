import { OFFLINE_FILES_CACHE, OFFLINE_LEGACY_FILES_CACHES, OFFLINE_THUMB_SIZE, OFFLINE_THUMBS_CACHE } from "@/lib/offline";
import type {
  OfflineIndexFile,
  OfflineIndexResponse,
  OfflinePause,
  OfflinePlanEntry,
  OfflinePlanResponse,
  OfflinePlanTotals,
} from "@/lib/offline";
import { backgroundDownloadActive, backgroundDownloadedBytes, downloadInBackground, stopBackgroundDownload } from "@/lib/offline-background";
import { getOfflineDb, wipeAllOnRevoke } from "@/lib/offline-db";
import type { OfflineCopyRecord, OfflineDb } from "@/lib/offline-db";

export const THUMB_WORKERS = 4;
export const COPY_WORKERS = 2;
/** How long the engine waits before looking again, by what it is waiting for. */
export const WAIT_PREPARING_MS = 5_000;
export const WAIT_PC_PAUSED_MS = 15_000;
export const WAIT_IDLE_MS = 60_000;
export const WAIT_DISABLED_MS = 5 * 60_000;
export const WAIT_STORAGE_FULL_MS = 5 * 60_000;
export const BACKOFF_MS = [3_000, 6_000, 12_000, 24_000, 48_000, 60_000] as const;
/** A copy that failed is left alone for a while, longer each time, and given up on for this session after a few tries. */
export const COPY_RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000] as const;
export const COPY_MAX_ATTEMPTS = 5;
/** How many copies a worker takes before the engine asks the PC what is new. */
export const REFRESH_EVERY = 25;
export const BACKGROUND_STALL_MS = 3 * 60_000;
export const STATE_EMIT_MS = 250;

export type SyncPhase = "idle" | "syncing" | "waiting" | "paused" | "disabled" | "revoked";
export type SyncWaiting = "network" | "pc" | "storage" | "preparing" | "error";

/** Everything a screen shows about the sync. A new object is made for every change. */
export interface OfflineSyncSnapshot {
  phase: SyncPhase;
  /** Why nothing is moving right now, when something is meant to be. */
  waiting: SyncWaiting | null;
  /** Short diagnostic detail when a request or local storage operation failed. */
  errorDetail: string | null;
  /** What the PC says it is not doing, when it is not doing it. */
  pcPaused: OfflinePause | null;
  etaSeconds: number | null;
  /** False when the PC has no video converter, so its videos cannot be prepared. */
  ffmpeg: boolean;
  thumbs: { done: number; total: number };
  copies: {
    /** Copies saved on this phone, and their size. */
    done: number;
    bytes: number;
    /** Copies the PC plans for this phone, minus those it cannot make. */
    planned: number;
    /** Copies the PC has not finished making. */
    pending: number;
    /** Copies that cannot be made. */
    failed: number;
    budgetBytes: number;
  };
  /** Android is downloading copies with the screen off. */
  background: boolean;
  lastSyncedAt: number | null;
}

export const INITIAL_SNAPSHOT: OfflineSyncSnapshot = {
  phase: "idle",
  waiting: null,
  errorDetail: null,
  pcPaused: null,
  etaSeconds: null,
  ffmpeg: true,
  thumbs: { done: 0, total: 0 },
  copies: { done: 0, bytes: 0, planned: 0, pending: 0, failed: 0, budgetBytes: 0 },
  background: false,
  lastSyncedAt: null,
};

export interface BackgroundPort {
  supported(): Promise<boolean>;
  active(): Promise<boolean>;
  start(queue: readonly { url: string; bytes: number }[]): Promise<number>;
  stop(): Promise<void>;
  downloaded(): Promise<number | null>;
}

export type OfflineStore = Pick<
  OfflineDb,
  "getMeta" | "setMeta" | "patchMeta" | "applySyncResponse" | "listFiles" | "listCopies" | "putCopies" | "deleteCopies"
>;

export interface SyncEnv {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  db: OfflineStore;
  caches: CacheStorage | null;
  origin: string;
  now(): number;
  online(): boolean;
  random(): number;
  background: BackgroundPort;
  /** Asks the browser to keep this origin's storage when space runs short. */
  persist?(): void;
  precacheShell?(): void;
  /** A thumbnail made in the browser, for a PC that cannot make them. */
  canvasThumb?(file: OfflineIndexFile, signal: AbortSignal): Promise<Response | null>;
  wipe(): Promise<void>;
}

class RevokedError extends Error {
  constructor() {
    super("This phone was removed from grabberX.");
  }
}

class NetworkError extends Error {}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`The PC answered with HTTP ${status}.`);
  }
}

class StorageFullError extends Error {
  constructor() {
    super("This phone is out of storage.");
  }
}

class AbortedError extends Error {}

function isAbort(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: string }).name === "AbortError";
}

function isQuota(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { name?: string; code?: number; message?: string };
  if (candidate.name === "QuotaExceededError" || candidate.name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
  if (candidate.code === 22) return true;
  return typeof candidate.message === "string" && /\bquota\b/i.test(candidate.message);
}

function isReachabilityError(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  return error instanceof HttpError && (error.status === 502 || error.status === 503 || error.status === 504);
}

function describeSyncError(step: string, error: unknown): string {
  let detail: string;
  if (error instanceof HttpError) {
    detail = `HTTP ${error.status}`;
  } else if (error instanceof Error) {
    const label = error.name && error.name !== "Error" && error.name !== "NetworkError" ? `${error.name}: ` : "";
    detail = `${label}${error.message || "Unexpected error"}`;
  } else {
    detail = String(error || "Unexpected error");
  }
  const compact = detail.replace(/\s+/g, " ").trim().slice(0, 140);
  return `${step}: ${compact}`;
}

/** Chromium's Cache.keys() rejects with AbortError ("Operation too large") once a cache holds tens of thousands of entries. */
async function readCacheUrls(cache: Cache): Promise<Set<string> | null> {
  try {
    return new Set((await cache.keys()).map((request) => request.url));
  } catch (error) {
    if (isQuota(error)) throw error;
    return null;
  }
}

function splitPath(path: string): { folder: string; filename: string } {
  const at = path.lastIndexOf("/");
  return at < 0 ? { folder: "", filename: path } : { folder: path.slice(0, at), filename: path.slice(at + 1) };
}

function queryUrl(route: string, account: string, path: string, v: string): string {
  return `${route}?${new URLSearchParams({ account, path, v }).toString()}`;
}

const thumbRoute = "/m/api/offline/thumb";
const copyRoute = "/m/api/offline/file";

const collator = new Intl.Collator(undefined, { numeric: true });

/** Newest first, by the post id in the file name; the same rule the PC plans with. */
function compareNewest(a: { name: string; id: string }, b: { name: string; id: string }): number {
  const byName = collator.compare(b.name, a.name);
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

interface PlanInfo {
  budgetBytes: number;
  totals: OfflinePlanTotals;
  paused: OfflinePause | null;
  etaSeconds: number | null;
  ffmpeg: boolean;
  imagePreset: string | undefined;
  videoPreset: string | undefined;
}

export interface SyncEngineOptions {
  thumbWorkers?: number;
  copyWorkers?: number;
}

/**
 * Keeps this phone's offline library up to date for as long as it runs, without being asked again.
 *
 * Two loops share it. The main one asks the PC for the library listing and for its plan (which files to keep, newest
 * first, and which copies are ready), then downloads the ready copies, and looks again soon after, so copies the PC
 * finishes later are collected too. The other one saves the small thumbnails. Neither waits for the other.
 *
 * Nothing here ends the loops except `stop()` and a revoked phone. A lost connection, a sleeping PC, a refused request
 * or a full disk becomes a visible wait and a retry; the engine keeps its place because what the phone holds is
 * read from its own records every time, never from how far a previous run got.
 */
export class OfflineSyncEngine {
  private snapshotValue: OfflineSyncSnapshot = INITIAL_SNAPSHOT;
  private loops: Promise<unknown> | null = null;
  private stopped = true;
  private userPaused = false;
  private revoked = false;
  private disabled = false;
  private offline = false;
  private pcDown = false;
  private syncError: string | null = null;
  private errorDetail: string | null = null;
  private currentStep = "sync";
  private failures = 0;
  private storageFull = false;
  private copying = false;
  private thumbing = false;
  private background = false;
  private lastSyncedAt: number | null = null;

  private readonly waiters = new Set<() => void>();
  private thumbWake: (() => void) | null = null;
  private runAbort = new AbortController();

  private files: OfflineIndexFile[] = [];
  private filesGeneration = 0;
  private thumbUrls = new Set<string>();
  private thumbKeysKnown = true;
  private thumbSkip = new Map<string, number>();
  private thumbsDone = 0;

  private plan = new Map<string, OfflinePlanEntry>();
  private planList: OfflinePlanEntry[] | null = null;
  private planEpoch: string | null = null;
  private planSeq = 0;
  private planInfo: PlanInfo | null = null;

  private copies = new Map<string, OfflineCopyRecord>();
  private heldBytes = 0;
  private needsAdopt = true;
  private loaded = false;
  private ready: Promise<void>;
  private markReady: () => void = () => {};

  private readonly unavailable = new Map<string, string>();
  private readonly attempts = new Map<string, number>();
  private readonly coolUntil = new Map<string, number>();
  private todo: OfflinePlanEntry[] = [];
  private cursor = 0;
  private sinceRefresh = 0;
  private rebuilding: Promise<void> | null = null;
  private passAbort = new AbortController();
  private passError: unknown = null;
  private refreshing: Promise<void> | null = null;

  private backgroundMark: { bytes: number; at: number } | null = null;
  private lastEmit = 0;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private metaDirty = 0;

  constructor(
    private readonly env: SyncEnv,
    private readonly onChange: (snapshot: OfflineSyncSnapshot) => void = () => {},
    private readonly options: SyncEngineOptions = {},
  ) {
    this.ready = this.newReady();
  }

  private newReady(): Promise<void> {
    return new Promise((resolve) => {
      this.markReady = resolve;
    });
  }

  /** Forgets everything held in memory. Only for a stopped engine whose stored data has just been wiped. */
  reset(): void {
    this.files = [];
    this.filesGeneration += 1;
    this.copies = new Map();
    this.heldBytes = 0;
    this.thumbUrls = new Set();
    this.thumbKeysKnown = true;
    this.thumbSkip.clear();
    this.thumbsDone = 0;
    this.plan = new Map();
    this.planList = null;
    this.planEpoch = null;
    this.planSeq = 0;
    this.planInfo = null;
    this.unavailable.clear();
    this.attempts.clear();
    this.coolUntil.clear();
    this.todo = [];
    this.cursor = 0;
    this.sinceRefresh = 0;
    this.loaded = false;
    this.needsAdopt = true;
    this.disabled = false;
    this.background = false;
    this.storageFull = false;
    this.pcDown = false;
    this.syncError = null;
    this.errorDetail = null;
    this.failures = 0;
    this.lastSyncedAt = null;
    this.ready = this.newReady();
    this.emit(true);
  }

  get snapshot(): OfflineSyncSnapshot {
    return this.snapshotValue;
  }

  get running(): boolean {
    return !this.stopped;
  }

  get paused(): boolean {
    return this.userPaused;
  }

  start(): void {
    if (!this.stopped || this.revoked) return;
    this.stopped = false;
    this.runAbort = new AbortController();
    this.passAbort = new AbortController();
    this.env.persist?.();
    this.loops = Promise.all([this.mainLoop(), this.thumbLoop()]);
    this.emit(true);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.markReady();
    this.runAbort.abort();
    this.passAbort.abort();
    this.nudge();
    await this.loops;
    this.loops = null;
    this.copying = false;
    this.thumbing = false;
    this.emit(true);
  }

  pause(): void {
    if (this.userPaused) return;
    this.userPaused = true;
    this.passAbort.abort();
    this.emit(true);
  }

  resume(): void {
    if (!this.userPaused) return;
    this.userPaused = false;
    this.emit(true);
    this.nudge();
  }

  /** Something changed (the connection is back, the app is in front again): look at the PC now. */
  nudge(): void {
    const waiting = [...this.waiters];
    this.waiters.clear();
    for (const wake of waiting) wake();
    this.thumbWake?.();
  }

  /** The app left the screen, where a running page soon stops working: let Android keep downloading. */
  async handOff(): Promise<void> {
    if (this.stopped || this.userPaused || this.disabled || this.revoked || this.background || !this.env.online()) return;
    if (!(await this.env.background.supported())) return;
    const queue = this.buildTodo();
    if (queue.length === 0) return;
    this.passAbort.abort();
    const handed = await this.env.background.start(queue.map((entry) => ({ url: this.copyUrl(entry), bytes: entry.bytes })));
    if (handed > 0) {
      this.background = true;
      this.backgroundMark = null;
      this.emit(true);
    }
    this.nudge();
  }

  /** The service worker finished a batch and stored what it fetched. */
  backgroundFinished(): void {
    this.background = false;
    this.backgroundMark = null;
    this.needsAdopt = true;
    this.emit(true);
    this.nudge();
  }

  private copyUrl(entry: OfflinePlanEntry): string {
    return queryUrl(copyRoute, entry.account, entry.path, entry.v);
  }

  private absolute(url: string): string {
    return new URL(url, this.env.origin).href;
  }

  private sleep(ms: number | null): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) {
        resolve();
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      this.waiters.add(done);
      if (ms !== null) timer = setTimeout(done, ms);
    });
  }

  private backoff(failures: number): number {
    const base = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]!;
    return Math.round(base * (0.8 + this.env.random() * 0.4));
  }

  /** Waits while the user has paused or the phone has no connection. False once the engine is stopped. */
  private async gate(): Promise<boolean> {
    while (!this.stopped) {
      if (this.userPaused) {
        this.emit(true);
        await this.sleep(null);
        continue;
      }
      if (!this.env.online()) {
        if (!this.offline) {
          this.offline = true;
          this.emit(true);
        }
        await this.sleep(null);
        continue;
      }
      if (this.offline) {
        this.offline = false;
        this.emit(true);
      }
      return true;
    }
    return false;
  }

  private async mainLoop(): Promise<void> {
    this.failures = 0;
    while (!this.stopped) {
      try {
        if (!(await this.gate())) break;
        const waitMs = await this.cycle();
        this.failures = 0;
        if (this.pcDown || this.syncError) {
          this.pcDown = false;
          this.syncError = null;
          this.errorDetail = null;
          this.emit(true);
        }
        await this.sleep(waitMs);
      } catch (error) {
        if (this.stopped) break;
        if (error instanceof RevokedError) {
          await this.handleRevoked();
          break;
        }
        if (error instanceof AbortedError) continue;
        this.failures += 1;
        this.copying = false;
        if (error instanceof StorageFullError || isQuota(error)) {
          this.pcDown = false;
          this.syncError = null;
          this.errorDetail = null;
          this.storageFull = true;
          this.emit(true);
          await this.sleep(WAIT_STORAGE_FULL_MS);
          this.storageFull = false;
          continue;
        }
        const detail = describeSyncError(this.currentStep, error);
        if (isReachabilityError(error)) {
          this.syncError = null;
          this.pcDown = this.env.online();
          this.errorDetail = this.pcDown ? detail : null;
        } else {
          console.error("grabberX: the offline sync hit a problem and will try again.", error);
          this.pcDown = false;
          this.syncError = detail;
          this.errorDetail = detail;
        }
        this.emit(true);
        await this.sleep(this.backoff(this.failures));
      }
    }
  }

  private async handleRevoked(): Promise<void> {
    if (this.revoked) return;
    this.revoked = true;
    this.stopped = true;
    this.markReady();
    this.runAbort.abort();
    this.passAbort.abort();
    await this.env.wipe().catch(() => {});
    this.files = [];
    this.copies.clear();
    this.heldBytes = 0;
    this.thumbUrls.clear();
    this.emit(true);
    this.nudge();
  }

  /** One round of the main loop. Returns how long to wait before the next. */
  private async cycle(): Promise<number> {
    await this.refresh();
    if (this.disabled) return WAIT_DISABLED_MS;
    if (!this.planInfo) return WAIT_PREPARING_MS;

    // Android's downloads, or the service worker's next batch, may be running: the page must not fetch the same copies.
    if (await this.env.background.active()) {
      if (!this.background) {
        this.background = true;
        this.emit(true);
      }
      await this.watchBackground();
      return WAIT_PREPARING_MS;
    }
    if (this.background) {
      this.background = false;
      this.backgroundMark = null;
      this.needsAdopt = true;
    }

    this.currentStep = "storage";
    await this.reconcile();
    this.passAbort = new AbortController();
    this.passError = null;
    this.copying = true;
    this.emit(true);
    let saved = 0;
    try {
      this.currentStep = "copy";
      saved = await this.copyPass();
    } finally {
      this.copying = false;
    }
    await this.writeMeta();
    this.emit(true);

    if (this.userPaused || this.stopped) return WAIT_IDLE_MS;
    const info = this.planInfo;
    if (info && info.totals.pending > 0) return info.paused ? WAIT_PC_PAUSED_MS : saved > 0 ? 500 : WAIT_PREPARING_MS;
    return WAIT_IDLE_MS;
  }

  /** The service worker has the downloads; step in if they stop making progress while the app is in front. */
  private async watchBackground(): Promise<void> {
    const bytes = await this.env.background.downloaded();
    const now = this.env.now();
    if (bytes === null) return;
    if (!this.backgroundMark || bytes !== this.backgroundMark.bytes) {
      this.backgroundMark = { bytes, at: now };
      return;
    }
    if (now - this.backgroundMark.at >= BACKGROUND_STALL_MS) {
      await this.env.background.stop();
      this.background = false;
      this.backgroundMark = null;
      this.needsAdopt = true;
      this.emit(true);
    }
  }

  // ---- The listing and the plan --------------------------------------------------------------------------------

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await this.env.fetch(url, { credentials: "same-origin", cache: "no-store", signal: this.runAbort.signal, ...init });
    } catch (error) {
      throw this.classify(error);
    }
  }

  private classify(error: unknown, signal?: AbortSignal): Error {
    if (this.stopped || signal?.aborted || isAbort(error)) return new AbortedError();
    if (isQuota(error)) return new StorageFullError();
    return new NetworkError(error instanceof Error ? error.message : "The PC could not be reached.");
  }

  /** Asks the PC for the library listing and the plan. Callers that arrive meanwhile share the answer. */
  private async refresh(): Promise<void> {
    this.refreshing ??= this.refreshNow().finally(() => {
      this.refreshing = null;
    });
    await this.refreshing;
  }

  private async refreshNow(): Promise<void> {
    if (!this.loaded) {
      this.currentStep = "storage";
      await this.load();
    }
    this.currentStep = "index";
    await this.syncIndex();
    if (this.disabled) {
      this.failures = 0;
      this.pcDown = false;
      this.syncError = null;
      this.errorDetail = null;
      this.emit(true);
      return;
    }
    this.currentStep = "plan";
    await this.syncPlan();
    const recovered = this.pcDown || this.syncError !== null;
    this.failures = 0;
    this.pcDown = false;
    this.syncError = null;
    this.errorDetail = null;
    this.lastSyncedAt = this.env.now();
    this.markReady();
    this.emit(recovered);
  }

  private async load(): Promise<void> {
    const db = this.env.db;
    const [files, copies] = await Promise.all([db.listFiles().catch(() => []), db.listCopies().catch(() => [])]);
    this.files = this.sortFiles(files);
    this.filesGeneration += 1;
    this.copies = new Map(copies.map((record) => [record.id, record]));
    this.heldBytes = copies.reduce((sum, record) => sum + record.bytes, 0);
    if (this.env.caches) {
      await Promise.all(OFFLINE_LEGACY_FILES_CACHES.map((name) => this.env.caches!.delete(name).catch(() => false)));
      const thumbs = await this.env.caches.open(OFFLINE_THUMBS_CACHE);
      const urls = await readCacheUrls(thumbs);
      if (urls) {
        this.thumbUrls = urls;
        this.thumbKeysKnown = true;
      } else {
        this.thumbUrls = new Set();
        this.thumbKeysKnown = false;
      }
    }
    this.loaded = true;
    this.env.precacheShell?.();
  }

  private sortFiles(files: readonly OfflineIndexFile[]): OfflineIndexFile[] {
    return [...files].sort((a, b) => compareNewest({ name: a.filename, id: a.id }, { name: b.filename, id: b.id }));
  }

  private async syncIndex(): Promise<void> {
    const meta = await this.env.db.getMeta().catch(() => null);
    const known = meta?.indexVersion && meta.indexVersion !== "disabled" ? meta.indexVersion : null;
    const res = await this.request(`/m/api/offline/index${known ? `?since=${encodeURIComponent(known)}` : ""}`, {
      headers: known ? { "if-none-match": `"${known}"` } : {},
    });
    if (res.status === 401) throw new RevokedError();
    const now = this.env.now();
    if (res.status === 304) {
      this.disabled = !meta?.enabled;
      if (meta?.enabled) await this.env.db.patchMeta({ lastSyncedAt: now }).catch(() => null);
      return;
    }
    if (!res.ok) throw new HttpError(res.status);
    let payload: OfflineIndexResponse;
    try {
      payload = (await res.json()) as OfflineIndexResponse;
    } catch {
      throw new HttpError(502);
    }
    if (!payload.enabled) {
      this.disabled = true;
      this.emit();
      return;
    }
    this.disabled = false;
    this.currentStep = "storage";
    await this.env.db.applySyncResponse(payload, now, this.thumbKeysKnown ? this.thumbUrls.size : undefined);
    this.files = this.sortFiles(await this.env.db.listFiles());
    this.filesGeneration += 1;
    await this.dropStaleThumbs();
    this.thumbWake?.();
  }

  private async dropStaleThumbs(): Promise<void> {
    if (!this.env.caches) return;
    const expected = new Set(this.files.map((file) => this.absolute(queryUrl(thumbRoute, file.account, this.pathOf(file), file.v))));
    const stale = [...this.thumbUrls].filter((url) => !expected.has(url));
    if (stale.length === 0) return;
    const cache = await this.env.caches.open(OFFLINE_THUMBS_CACHE);
    for (const url of stale) {
      await cache.delete(url).catch(() => false);
      this.thumbUrls.delete(url);
    }
  }

  private pathOf(file: Pick<OfflineIndexFile, "folder" | "filename">): string {
    return file.folder ? `${file.folder}/${file.filename}` : file.filename;
  }

  private async syncPlan(): Promise<void> {
    const params = new URLSearchParams();
    if (this.planEpoch !== null) {
      params.set("since", String(this.planSeq));
      params.set("epoch", this.planEpoch);
    }
    const query = params.toString();
    const res = await this.request(`/m/api/offline/plan${query ? `?${query}` : ""}`);
    if (res.status === 401) throw new RevokedError();
    if (!res.ok) throw new HttpError(res.status);
    let plan: OfflinePlanResponse;
    try {
      plan = (await res.json()) as OfflinePlanResponse;
    } catch {
      throw new HttpError(502);
    }
    if (!plan.enabled) {
      this.disabled = true;
      return;
    }
    this.disabled = false;

    let added = false;
    if (plan.full) {
      this.plan = new Map(plan.entries.map((entry) => [entry.id, entry]));
      this.planList = plan.entries;
    } else {
      for (const entry of plan.entries) {
        if (!this.plan.has(entry.id)) added = true;
        this.plan.set(entry.id, entry);
      }
      for (const id of plan.removed) this.plan.delete(id);
      this.planList = null;
    }
    this.planEpoch = plan.epoch;
    this.planSeq = plan.seq;
    this.planInfo = {
      budgetBytes: plan.budgetBytes,
      totals: plan.totals,
      paused: plan.paused,
      etaSeconds: plan.etaSeconds,
      ffmpeg: plan.ffmpeg,
      imagePreset: plan.imagePreset,
      videoPreset: plan.videoPreset,
    };
    if (added) this.planList = null;
    for (const entry of plan.entries) {
      // An entry that changed is worth another try, whatever went wrong with it before.
      if (this.unavailable.get(entry.id) !== undefined && this.unavailable.get(entry.id) !== `${entry.v}|${entry.state}`) {
        this.unavailable.delete(entry.id);
        this.attempts.delete(entry.id);
      }
    }
  }

  /** The plan in order, newest first. */
  private orderedPlan(): OfflinePlanEntry[] {
    if (this.planList) return this.planList;
    const list = [...this.plan.values()].sort((a, b) =>
      compareNewest({ name: splitPath(a.path).filename, id: a.id }, { name: splitPath(b.path).filename, id: b.id }),
    );
    this.planList = list;
    return list;
  }

  // ---- What is saved on this phone -----------------------------------------------------------------------------

  private presetOf(kind: OfflinePlanEntry["kind"]): string | undefined {
    return kind === "image" ? this.planInfo?.imagePreset : this.planInfo?.videoPreset;
  }

  private holds(entry: OfflinePlanEntry): boolean {
    const record = this.copies.get(entry.id);
    return record !== undefined && record.v === entry.v && record.preset === this.presetOf(entry.kind);
  }

  private async removeCopies(records: readonly OfflineCopyRecord[]): Promise<void> {
    if (records.length === 0) return;
    const cache = this.env.caches ? await this.env.caches.open(OFFLINE_FILES_CACHE) : null;
    for (const record of records) {
      await cache?.delete(record.url).catch(() => false);
      if (this.copies.delete(record.id)) this.heldBytes -= record.bytes;
    }
    await this.env.db.deleteCopies(records.map((record) => record.id)).catch(() => {});
  }

  /** Makes the records match the plan and the cache: adopts copies the service worker stored, drops what is stale. */
  private async reconcile(): Promise<void> {
    if (!this.env.caches) return;
    const cache = await this.env.caches.open(OFFLINE_FILES_CACHE);
    if (this.needsAdopt) {
      this.needsAdopt = false;
      const cached = await readCacheUrls(cache);
      const adopted: OfflineCopyRecord[] = [];
      let lost: OfflineCopyRecord[];
      if (cached) {
        const byUrl = new Map([...this.plan.values()].map((entry) => [this.absolute(this.copyUrl(entry)), entry]));
        for (const url of cached) {
          const entry = byUrl.get(url);
          if (!entry) {
            await cache.delete(url).catch(() => false);
            continue;
          }
          const preset = this.presetOf(entry.kind);
          const record = this.copies.get(entry.id);
          if (record && record.v === entry.v) continue;
          if (!preset || entry.state !== "ready") continue;
          const made: OfflineCopyRecord = { id: entry.id, url: this.copyUrl(entry), v: entry.v, kind: entry.kind, preset, bytes: entry.bytes };
          adopted.push(made);
          this.copies.set(entry.id, made);
          this.heldBytes += made.bytes;
        }
        lost = [...this.copies.values()].filter((record) => !cached.has(this.absolute(record.url)));
      } else {
        for (const entry of this.plan.values()) {
          const preset = this.presetOf(entry.kind);
          const record = this.copies.get(entry.id);
          if ((record && record.v === entry.v) || !preset || entry.state !== "ready") continue;
          const url = this.copyUrl(entry);
          if ((await cache.match(url).catch(() => undefined)) === undefined) continue;
          const made: OfflineCopyRecord = { id: entry.id, url, v: entry.v, kind: entry.kind, preset, bytes: entry.bytes };
          adopted.push(made);
          this.copies.set(entry.id, made);
          this.heldBytes += made.bytes;
        }
        lost = [];
        for (const record of this.copies.values()) {
          if ((await cache.match(record.url).catch(() => undefined)) === undefined) lost.push(record);
        }
      }
      await this.env.db.putCopies(adopted).catch(() => {});
      for (const record of lost) {
        this.copies.delete(record.id);
        this.heldBytes -= record.bytes;
      }
      await this.env.db.deleteCopies(lost.map((record) => record.id)).catch(() => {});
    }
    const stale: OfflineCopyRecord[] = [];
    for (const record of this.copies.values()) {
      const entry = this.plan.get(record.id);
      const preset = this.presetOf(record.kind);
      if (!entry || entry.v !== record.v || !preset || record.preset !== preset) stale.push(record);
    }
    await this.removeCopies(stale);
  }

  private buildTodo(): OfflinePlanEntry[] {
    const now = this.env.now();
    const budget = this.planInfo?.budgetBytes ?? Number.POSITIVE_INFINITY;
    let used = this.heldBytes;
    const todo: OfflinePlanEntry[] = [];
    for (const entry of this.orderedPlan()) {
      if (entry.state !== "ready" || this.holds(entry)) continue;
      if (this.unavailable.get(entry.id) === `${entry.v}|${entry.state}`) continue;
      if ((this.coolUntil.get(entry.id) ?? 0) > now) continue;
      if (used + entry.bytes > budget) break;
      used += entry.bytes;
      todo.push(entry);
    }
    return todo;
  }

  // ---- Downloading copies --------------------------------------------------------------------------------------

  private async copyPass(): Promise<number> {
    if (!this.env.caches) return 0;
    this.todo = this.buildTodo();
    this.cursor = 0;
    this.sinceRefresh = 0;
    let saved = 0;
    const worker = async () => {
      for (;;) {
        const entry = await this.claim();
        if (!entry) return;
        try {
          if (await this.downloadCopy(entry)) saved += 1;
        } catch (error) {
          this.passError ??= error;
          this.passAbort.abort();
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: this.options.copyWorkers ?? COPY_WORKERS }, worker));
    const error = this.passError;
    this.passError = null;
    if (error && !(error instanceof AbortedError)) throw error;
    if (this.passAbort.signal.aborted && (this.stopped || this.userPaused)) throw new AbortedError();
    return saved;
  }

  private async claim(): Promise<OfflinePlanEntry | null> {
    for (;;) {
      if (this.passAbort.signal.aborted || this.stopped) return null;
      if (this.cursor < this.todo.length && this.sinceRefresh < REFRESH_EVERY) {
        this.sinceRefresh += 1;
        return this.todo[this.cursor++]!;
      }
      if (this.rebuilding) {
        await this.rebuilding.catch(() => {});
        continue;
      }
      if (this.sinceRefresh === 0) return null;
      this.rebuilding = this.rebuildTodo().finally(() => {
        this.rebuilding = null;
      });
      try {
        await this.rebuilding;
      } catch (error) {
        this.passError ??= error;
        this.passAbort.abort();
        return null;
      }
    }
  }

  /** Between batches: asks the PC what is new, so copies it finished meanwhile are taken in the same pass. */
  private async rebuildTodo(): Promise<void> {
    await this.refresh();
    if (!this.disabled) {
      this.currentStep = "storage";
      await this.reconcile();
    }
    this.currentStep = "copy";
    this.todo = this.disabled ? [] : this.buildTodo();
    this.cursor = 0;
    this.sinceRefresh = 0;
    this.emit();
  }

  private cool(entry: OfflinePlanEntry): void {
    const tries = (this.attempts.get(entry.id) ?? 0) + 1;
    this.attempts.set(entry.id, tries);
    if (tries >= COPY_MAX_ATTEMPTS) {
      this.unavailable.set(entry.id, `${entry.v}|${entry.state}`);
      return;
    }
    this.coolUntil.set(entry.id, this.env.now() + COPY_RETRY_MS[Math.min(tries, COPY_RETRY_MS.length) - 1]!);
  }

  /** Saves one copy. False when it was left for later. */
  private async downloadCopy(entry: OfflinePlanEntry): Promise<boolean> {
    const url = this.copyUrl(entry);
    let res: Response;
    try {
      res = await this.env.fetch(url, { credentials: "same-origin", cache: "no-store", signal: this.passAbort.signal });
    } catch (error) {
      throw this.classify(error, this.passAbort.signal);
    }
    if (res.status === 401) throw new RevokedError();
    if (res.status === 202) {
      this.coolUntil.set(entry.id, this.env.now() + COPY_RETRY_MS[0]);
      return false;
    }
    if (res.status === 422 || res.status === 501) {
      this.unavailable.set(entry.id, `${entry.v}|${entry.state}`);
      this.emit();
      return false;
    }
    if (!res.ok) {
      this.cool(entry);
      if (res.status >= 500) throw new HttpError(res.status);
      return false;
    }
    const declared = Number(res.headers.get("content-length"));
    const preset = this.presetOf(entry.kind);
    if (!this.env.caches || !preset) return false;
    try {
      const cache = await this.env.caches.open(OFFLINE_FILES_CACHE);
      await cache.put(url, res);
    } catch (error) {
      if (isQuota(error)) throw new StorageFullError();
      if (this.passAbort.signal.aborted || isAbort(error)) throw new AbortedError();
      this.cool(entry);
      throw new NetworkError(error instanceof Error ? error.message : "The copy did not arrive.");
    }
    const bytes = Number.isFinite(declared) && declared > 0 ? declared : entry.bytes;
    const record: OfflineCopyRecord = { id: entry.id, url, v: entry.v, kind: entry.kind, preset, bytes };
    const previous = this.copies.get(entry.id);
    if (previous) this.heldBytes -= previous.bytes;
    this.copies.set(entry.id, record);
    this.heldBytes += bytes;
    this.attempts.delete(entry.id);
    this.coolUntil.delete(entry.id);
    await this.env.db.putCopies([record]).catch(() => {});
    this.failures = 0;
    this.storageFull = false;
    this.metaDirty += 1;
    if (this.metaDirty >= 25) await this.writeMeta();
    this.emit();
    return true;
  }

  private async writeMeta(): Promise<void> {
    this.metaDirty = 0;
    const info = this.planInfo;
    if (!info) return;
    const failed = info.totals.failed + this.unavailable.size;
    await this.env.db
      .patchMeta({
        thumbCount: this.thumbsDone,
        fileTotal: Math.max(0, info.totals.planned - info.totals.failed),
        fileCount: this.copies.size,
        fileBytes: this.heldBytes,
        filePending: info.totals.pending,
        fileFailed: failed,
        lastSyncedAt: this.lastSyncedAt ?? this.env.now(),
        ...(info.imagePreset ? { imagePreset: info.imagePreset } : {}),
        ...(info.videoPreset ? { videoPreset: info.videoPreset } : {}),
      })
      .catch(() => null);
  }

  // ---- Thumbnails ----------------------------------------------------------------------------------------------

  private async thumbLoop(): Promise<void> {
    await this.ready;
    let failures = 0;
    while (!this.stopped) {
      try {
        if (!(await this.gate())) break;
        if (this.disabled || this.files.length === 0) {
          await this.waitForThumbWork(WAIT_IDLE_MS);
          continue;
        }
        const generation = this.filesGeneration;
        const finished = await this.thumbPass();
        failures = 0;
        if (finished && generation === this.filesGeneration) await this.waitForThumbWork(WAIT_IDLE_MS);
      } catch (error) {
        if (this.stopped) break;
        if (error instanceof RevokedError) {
          await this.handleRevoked();
          break;
        }
        if (error instanceof AbortedError) continue;
        failures += 1;
        if (!(error instanceof NetworkError) && !(error instanceof HttpError)) console.error("grabberX: thumbnails hit a problem.", error);
        await this.waitForThumbWork(this.backoff(failures));
      } finally {
        this.thumbing = false;
      }
    }
  }

  private waitForThumbWork(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) {
        resolve();
        return;
      }
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.thumbWake = () => {
        this.thumbWake = null;
        done();
      };
    });
  }

  /** Saves the thumbnails that are missing, newest first. True when none are left that could be saved. */
  private async thumbPass(): Promise<boolean> {
    const now = this.env.now();
    const thumbCache = this.env.caches ? await this.env.caches.open(OFFLINE_THUMBS_CACHE) : null;
    if (!thumbCache) return true;
    const missing = this.files.filter((file) => {
      const url = this.absolute(queryUrl(thumbRoute, file.account, this.pathOf(file), file.v));
      return !this.thumbUrls.has(url) && (this.thumbSkip.get(file.id) ?? 0) <= now;
    });
    this.thumbsDone = this.files.length - missing.length;
    this.emit();
    if (missing.length === 0) return true;

    this.thumbing = true;
    this.emit(true);
    const abort = new AbortController();
    const onOuterAbort = () => abort.abort();
    this.runAbort.signal.addEventListener("abort", onOuterAbort, { once: true });
    let index = 0;
    let failure: unknown = null;

    const worker = async () => {
      while (!abort.signal.aborted && !this.userPaused && this.env.online()) {
        const file = missing[index++];
        if (!file) return;
        const rel = queryUrl(thumbRoute, file.account, this.pathOf(file), file.v);
        try {
          if (!this.thumbKeysKnown && (await thumbCache.match(rel).catch(() => undefined)) !== undefined) {
            this.thumbUrls.add(this.absolute(rel));
            this.thumbsDone += 1;
            this.emit();
            continue;
          }
          const res = await this.env.fetch(rel, { credentials: "same-origin", signal: abort.signal });
          if (res.status === 401) throw new RevokedError();
          let stored: Response | null = null;
          if (res.ok) stored = res;
          else if (res.status === 501 && file.kind === "image") stored = (await this.env.canvasThumb?.(file, abort.signal)) ?? null;
          if (stored) {
            await thumbCache.put(rel, stored);
            this.thumbUrls.add(this.absolute(rel));
            this.thumbsDone += 1;
            this.emit();
          } else {
            // 404 for a video without a poster, 5xx for one bad file: leave it for a while, not for good.
            this.thumbSkip.set(file.id, this.env.now() + (res.status >= 500 ? 5 : 30) * 60_000);
            this.thumbsDone += 1;
            this.emit();
          }
        } catch (error) {
          if (error instanceof RevokedError) {
            failure ??= error;
            abort.abort();
            return;
          }
          if (abort.signal.aborted || isAbort(error)) return;
          failure ??= isQuota(error) ? new StorageFullError() : new NetworkError("The PC could not be reached.");
          abort.abort();
          return;
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: this.options.thumbWorkers ?? THUMB_WORKERS }, worker));
    } finally {
      this.runAbort.signal.removeEventListener("abort", onOuterAbort);
    }
    this.thumbing = false;
    this.emit(true);
    if (failure instanceof StorageFullError) {
      this.storageFull = true;
      this.emit(true);
      return false;
    }
    if (failure) throw failure;
    if (this.stopped) throw new AbortedError();
    if (this.userPaused || !this.env.online()) return false;
    return index >= missing.length;
  }

  // ---- State shown to screens ----------------------------------------------------------------------------------

  private compose(): OfflineSyncSnapshot {
    const info = this.planInfo;
    const failed = info ? info.totals.failed + this.unavailable.size : 0;
    const planned = info ? Math.max(0, info.totals.planned - info.totals.failed) : 0;
    const pending = info?.totals.pending ?? 0;
    let phase: SyncPhase = "idle";
    let waiting: SyncWaiting | null = null;
    if (this.revoked) phase = "revoked";
    else if (this.userPaused) phase = "paused";
    else if (this.disabled) phase = "disabled";
    else if (this.offline) {
      phase = "waiting";
      waiting = "network";
    } else if (this.pcDown) {
      phase = "waiting";
      waiting = "pc";
    } else if (this.syncError) {
      phase = "waiting";
      waiting = "error";
    } else if (this.storageFull) {
      phase = "waiting";
      waiting = "storage";
    } else if (this.copying || this.thumbing) {
      phase = "syncing";
    } else if (pending > 0 && !this.background) {
      phase = "waiting";
      waiting = "preparing";
    }
    return {
      phase,
      waiting,
      errorDetail: waiting === "pc" || waiting === "error" ? this.errorDetail : null,
      pcPaused: info?.paused ?? null,
      etaSeconds: info?.etaSeconds ?? null,
      ffmpeg: info?.ffmpeg ?? true,
      thumbs: { done: this.thumbsDone, total: this.files.length },
      copies: {
        done: this.copies.size,
        bytes: Math.max(0, this.heldBytes),
        planned,
        pending,
        failed,
        budgetBytes: info?.budgetBytes ?? 0,
      },
      background: this.background,
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  /** Tells the screens. Frequent changes are spread out; `immediate` is for changes the person would notice. */
  private emit(immediate = false): void {
    const now = this.env.now();
    if (!immediate && now - this.lastEmit < STATE_EMIT_MS) {
      this.emitTimer ??= setTimeout(() => {
        this.emitTimer = null;
        this.emit(true);
      }, STATE_EMIT_MS);
      return;
    }
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.lastEmit = now;
    this.snapshotValue = this.compose();
    this.onChange(this.snapshotValue);
  }
}

// ---- The browser's side of it ----------------------------------------------------------------------------------

export interface StorageUsage {
  usage: number;
  quota: number;
  persisted: boolean;
}

export async function getStorageUsage(): Promise<StorageUsage | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
  try {
    const [est, persisted] = await Promise.all([
      navigator.storage.estimate(),
      navigator.storage.persisted ? navigator.storage.persisted().catch(() => false) : Promise.resolve(false),
    ]);
    return { usage: est.usage ?? 0, quota: est.quota ?? 0, persisted };
  } catch {
    return null;
  }
}

/** Browser-side canvas fallback for when the PC cannot make thumbnails. */
async function canvasThumbFallback(file: OfflineIndexFile, signal: AbortSignal): Promise<Response | null> {
  if (file.kind !== "image" || typeof document === "undefined") return null;
  const params = new URLSearchParams({ account: file.account, path: file.folder ? `${file.folder}/${file.filename}` : file.filename, v: file.v });
  const res = await fetch(`/api/media?${params.toString()}`, { credentials: "same-origin", signal });
  if (res.status === 401) throw new RevokedError();
  if (!res.ok) return null;
  const objectUrl = URL.createObjectURL(await res.blob());
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });
    const scale = Math.min(1, OFFLINE_THUMB_SIZE / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob =
      (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.72))) ??
      (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.78)));
    return blob ? new Response(blob, { status: 200, headers: { "content-type": blob.type || "image/webp" } }) : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function createBrowserEnv(db: OfflineDb = getOfflineDb()): SyncEnv {
  return {
    fetch: (input, init) => fetch(input, init),
    db,
    caches: typeof caches === "undefined" ? null : caches,
    origin: window.location.origin,
    now: () => Date.now(),
    online: () => navigator.onLine,
    random: () => Math.random(),
    background: {
      supported: async () => {
        if (!("serviceWorker" in navigator) || !("BackgroundFetchManager" in window)) return false;
        const registration = await navigator.serviceWorker.getRegistration("/m").catch(() => undefined);
        return registration?.active !== undefined && registration?.active !== null;
      },
      active: backgroundDownloadActive,
      start: (queue) => downloadInBackground(queue),
      stop: stopBackgroundDownload,
      downloaded: backgroundDownloadedBytes,
    },
    persist: () => {
      if (navigator.storage?.persist) void navigator.storage.persist().catch(() => false);
    },
    precacheShell: () => {
      if ("serviceWorker" in navigator) navigator.serviceWorker.controller?.postMessage({ type: "PRECACHE_OFFLINE_SHELL" });
    },
    canvasThumb: canvasThumbFallback,
    wipe: () => wipeAllOnRevoke(db),
  };
}
