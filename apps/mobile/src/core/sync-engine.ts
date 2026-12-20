import type { OfflineIndexFile, OfflinePlanEntry, OfflinePlanResponse } from "@grabberx/shared/lib/offline";
import type { OfflineSyncSnapshot } from "@grabberx/shared/lib/offline-status";
import { ApiError, copySource, offlineThumbSource } from "./api";
import type { Session } from "./api";
import { applyPlan, copyFileName, copyStatus, fileKey, nextDownloads, PART_SUFFIX, presetOf, readCopies, staleNames } from "./offline-plan";
import type { HeldCopy, Plan } from "./offline-plan";

export type Folder = "copies" | "thumbs";

/** The phone's disk and network transfers, so the engine itself runs anywhere. */
export interface SyncStore {
  list(folder: Folder): string[];
  size(folder: Folder, name: string): number;
  /** Downloads into `name`, continuing from the bytes there, and resolves with its size. A failure keeps what arrived. */
  transfer(folder: Folder, name: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<number>;
  rename(folder: Folder, name: string, to: string): void;
  remove(folder: Folder, name: string): void;
  uri(folder: Folder, name: string): string;
  freeBytes(): number;
}

export interface SyncPc {
  plan(session: Session, since: { epoch: string; seq: number } | null): Promise<OfflinePlanResponse>;
  /** Asks what the PC would answer for a copy, without downloading it. `etag` names the version and quality it would send. */
  probe(session: Session, url: string): Promise<{ status: number; bytes: number; etag?: string | null }>;
}

/** Why saving waits for something outside the app: a charger, or a network that isn't metered. */
export type SyncCondition = "charging" | "unmetered";

interface SyncOptions {
  session: Session;
  store: SyncStore;
  pc: SyncPc;
  /** The PC's plan changed, so its file list probably did too. */
  onPlanChanged: () => void;
  onRevoked: () => void;
  /** Asked before each round: what the person's own conditions are waiting for, if anything. */
  blockedBy?: () => SyncCondition | null;
  /** Whether the phone keeps this file whole elsewhere, so its smaller copy would only take the room twice. */
  heldInFull?: (file: Pick<OfflinePlanEntry, "id" | "v">) => boolean;
  now?: () => number;
}

const MINUTE = 60_000;
/** How many copies are taken before the PC is asked what is new. */
const BATCH = 25;
const WAIT = { preparing: 5000, pcPaused: 15_000, idle: MINUTE, long: 5 * MINUTE };
const BACKOFF_MS = [3000, 6000, 12_000, 24_000, 48_000, MINUTE];
const COPY_RETRY_MS = [MINUTE / 2, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE];
/** Room left for the rest of the phone. */
const SPARE_BYTES = 200 * 1024 * 1024;
const EMIT_MS = 300;
/** Asking the disk how full it is blocks the app, so thumbnails, which are tiny, ask only now and then. */
const SPACE_CHECK_EVERY = 25;
/** How often a wait for a charger or Wi-Fi looks again. */
const CONDITION_POLL_MS = 15_000;
export const DEFAULT_SYNC_WORKERS = 4;

/** Whether two snapshots say the same, field by field: they are made up to a few times a second, so no stringify. */
function sameSnapshot(a: OfflineSyncSnapshot, b: OfflineSyncSnapshot): boolean {
  return (
    a.phase === b.phase &&
    a.waiting === b.waiting &&
    a.errorDetail === b.errorDetail &&
    a.pcPaused === b.pcPaused &&
    a.etaSeconds === b.etaSeconds &&
    a.ffmpeg === b.ffmpeg &&
    a.background === b.background &&
    a.lastSyncedAt === b.lastSyncedAt &&
    a.current === b.current &&
    a.thumbs.done === b.thumbs.done &&
    a.thumbs.total === b.thumbs.total &&
    a.copies.done === b.copies.done &&
    a.copies.bytes === b.copies.bytes &&
    a.copies.planned === b.copies.planned &&
    a.copies.pending === b.copies.pending &&
    a.copies.failed === b.copies.failed &&
    a.copies.budgetBytes === b.copies.budgetBytes
  );
}

export const INITIAL_SYNC: OfflineSyncSnapshot = {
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
  current: null,
};

/**
 * Resolves with nothing as soon as `signal` aborts. A request for the plan can't be cancelled, and may wait a minute on
 * a PC that is off: stopping the engine, as unpairing does, must not wait for it.
 */
function unlessAborted<T>(job: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const give = () => resolve(undefined);
    signal.addEventListener("abort", give, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener("abort", give));
  });
}

class StorageFull extends Error {}
class Revoked extends Error {}

/**
 * Keeps the phone's saved thumbnails and copies matching the PC, for as long as the app is in front, without being
 * asked. One loop collects the copies in the PC's plan, the other the thumbnails; neither waits for the other.
 * What the phone holds is read from its disk, so any interruption carries on where it stopped.
 */
export class SyncEngine {
  private snapshotValue = INITIAL_SYNC;
  private readonly listeners = new Set<() => void>();
  private readonly copies = new Map<string, HeldCopy>();
  /** What `copies` add up to, kept as they come and go rather than summed at every emit. */
  private copiesBytes = 0;
  /** The rest of the copies folder: half downloads, mostly. */
  private readonly loose = new Set<string>();
  private readonly thumbs = new Set<string>();
  private files: OfflineIndexFile[] = [];
  /** The list whose leftover thumbnails have been cleared away. */
  private tidied: OfflineIndexFile[] | null = null;
  /** The list with no thumbnail left to fetch before `until`, so the idle minutes needn't walk it again. */
  private rested: { files: OfflineIndexFile[]; until: number } | null = null;
  private plan: Plan | null = null;
  private stopped = true;
  private paused = false;
  /** Android's Battery Saver is on and saving is to wait for it. */
  private saving = false;
  private foreground = true;
  private abort = new AbortController();
  private loops: Promise<unknown> = Promise.resolve();
  private readonly sleepers = new Set<() => void>();
  private thumbSleeper: (() => void) | null = null;
  private disabled = false;
  /** How many of the two loops are downloading right now. */
  private working = 0;
  private trouble: { kind: "pc" | "storage" | "error"; detail: string | null } | null = null;
  private lastSyncedAt: number | null = null;
  /** Goes up each time the PC answers after not answering, which thumbnails wait for. */
  private pcBack = 0;
  /** Copies left alone for a while, by key. */
  private readonly cooling = new Map<string, { until: number; tries: number }>();
  /** Copies the PC says it can't make, by key. */
  private readonly impossible = new Set<string>();
  private readonly thumbSkip = new Map<string, number>();
  /** Accounts whose copies this phone doesn't keep, by folder name. Their thumbnails still come. */
  private leftOut: ReadonlySet<string> = new Set();
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  /** Copies fetched at the same time. */
  private workers = DEFAULT_SYNC_WORKERS;
  /** What the person's conditions wait for, from the last look. */
  private condition: SyncCondition | null = null;
  /** The copies being fetched now, by name. */
  private readonly fetching = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly options: SyncOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Reads what is already on the phone, so it can be shown before the PC is asked anything. The only time the folders
   * are listed: from here on the engine knows what it has written and removed, and listing thousands of files blocks
   * the app. When `preloaded` is given, the folders were already listed off the main thread.
   */
  load(preloaded?: { copies?: readonly string[]; thumbs?: readonly string[] }): void {
    const { store } = this.options;
    this.copies.clear();
    this.copiesBytes = 0;
    this.loose.clear();
    const names = preloaded?.copies ?? store.list("copies");
    for (const [key, copy] of readCopies(names)) this.holdCopy(key, copy);
    for (const name of names) if (this.copies.get(name.slice(0, 16))?.name !== name) this.loose.add(name);
    this.thumbs.clear();
    for (const name of preloaded?.thumbs ?? store.list("thumbs")) {
      // A thumbnail is never continued, so half of one is only in the way.
      if (name.endsWith(PART_SUFFIX)) store.remove("thumbs", name);
      else this.thumbs.add(name);
    }
    this.emit();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.abort = new AbortController();
    this.loops = Promise.all([this.loop(() => this.copyRound(), false), this.loop(() => this.thumbRound(), true)]);
    this.emit();
  }

  async stop(): Promise<void> {
    this.halt();
    await this.loops;
  }

  private halt(): void {
    this.stopped = true;
    this.abort.abort();
    this.wake();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.interrupt();
  }

  /** Android stops an app's work soon after it leaves the screen, so transfers stop cleanly and resume later. */
  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    this.interrupt();
  }

  /** Copies of these accounts are not collected. What is already here stays until `dropCopies`. */
  setLeftOut(accounts: ReadonlySet<string>): void {
    this.leftOut = accounts;
    this.interrupt();
    this.emit();
  }

  /** How many copies to fetch at once, 1 to 8. */
  setWorkers(count: number): void {
    this.workers = Math.max(1, Math.min(8, Math.round(count)));
  }

  /** The PC gave up on some copies, or they were left alone for a while: ask for them all again now. */
  retryFailed(): void {
    this.impossible.clear();
    this.cooling.clear();
    this.thumbSkip.clear();
    this.rested = null;
    this.wake();
    this.emit();
  }

  setBatterySaving(saving: boolean): void {
    if (this.saving === saving) return;
    this.saving = saving;
    this.interrupt();
  }

  private get held(): boolean {
    return this.paused || this.saving || !this.foreground;
  }

  private interrupt(): void {
    if (this.held) {
      this.abort.abort();
      this.abort = new AbortController();
    }
    this.wake();
    this.emit();
  }

  /**
   * The files kept whole elsewhere changed. A copy of one now kept goes; when some stopped being kept (`grew` false),
   * the engine looks again so their copies come back.
   */
  heldInFullChanged(grew: boolean): void {
    this.dropHeldInFull();
    if (!grew) this.wake();
    this.emit();
  }

  /** Removes the copies of planned files that the phone keeps whole elsewhere. */
  private dropHeldInFull(): void {
    const plan = this.plan;
    const held = this.options.heldInFull;
    if (!plan || !held) return;
    for (const entry of plan.ordered) {
      if (!held(entry)) continue;
      const key = fileKey(entry);
      const copy = this.copies.get(key);
      if (!copy) continue;
      this.options.store.remove("copies", copy.name);
      this.dropCopy(key);
    }
  }

  /** Something changed, or the person asked: look at the PC now. */
  nudge(): void {
    this.cooling.clear();
    this.wake();
  }

  private wake(): void {
    for (const resolve of [...this.sleepers]) resolve();
  }

  setFiles(files: OfflineIndexFile[]): void {
    if (files === this.files) return;
    this.files = files;
    this.thumbSleeper?.();
    this.emit();
  }

  private holdCopy(key: string, copy: HeldCopy): void {
    this.copiesBytes += copy.bytes - (this.copies.get(key)?.bytes ?? 0);
    this.copies.set(key, copy);
  }

  private dropCopy(key: string): void {
    const held = this.copies.get(key);
    if (!held) return;
    this.copiesBytes -= held.bytes;
    this.copies.delete(key);
  }

  thumbUri(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
    const key = fileKey(file);
    return this.thumbs.has(key) ? this.options.store.uri("thumbs", key) : null;
  }

  copyUri(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
    const copy = this.copies.get(fileKey(file));
    return copy ? this.options.store.uri("copies", copy.name) : null;
  }

  /** The size of this phone's copy of a file, when it has one. */
  copyBytes(file: Pick<OfflineIndexFile, "id" | "v">): number | null {
    return this.copies.get(fileKey(file))?.bytes ?? null;
  }

  /** Removes the copies of these files to free the phone, keeping their thumbnails. */
  dropCopies(files: readonly Pick<OfflineIndexFile, "id" | "v">[]): void {
    for (const file of files) {
      const key = fileKey(file);
      const copy = this.copies.get(key);
      if (!copy) continue;
      this.options.store.remove("copies", copy.name);
      this.dropCopy(key);
    }
    this.emit();
  }

  /** Drops what is saved for files that were just deleted. */
  forget(files: readonly Pick<OfflineIndexFile, "id" | "v">[]): void {
    for (const file of files) {
      const key = fileKey(file);
      const copy = this.copies.get(key);
      if (copy) this.options.store.remove("copies", copy.name);
      this.dropCopy(key);
      if (this.thumbs.delete(key)) this.options.store.remove("thumbs", key);
      this.plan?.entries.delete(file.id);
    }
    const plan = this.plan;
    if (plan) this.plan = { ...plan, ordered: plan.ordered.filter((entry) => plan.entries.has(entry.id)) };
    this.emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): OfflineSyncSnapshot => this.snapshotValue;

  private sleep(ms: number | null, onThumbWork = false): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        this.sleepers.delete(done);
        if (this.thumbSleeper === done) this.thumbSleeper = null;
        resolve();
      };
      this.sleepers.add(done);
      if (onThumbWork) this.thumbSleeper = done;
      if (ms !== null) timer = setTimeout(done, ms);
    });
  }

  /** Runs one kind of round for good. A failure becomes a visible wait and another try. */
  private async loop(round: () => Promise<number>, thumbs: boolean): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      if (this.held) {
        await this.sleep(null);
        continue;
      }
      const condition = this.options.blockedBy?.() ?? null;
      if (condition !== this.condition) {
        this.condition = condition;
        this.emit();
      }
      if (condition) {
        // Nothing tells the app when a charger or Wi-Fi comes, so it looks again now and then.
        await this.sleep(CONDITION_POLL_MS);
        continue;
      }
      const { signal } = this.abort;
      const files = this.files;
      const back = this.pcBack;
      try {
        const wait = await round();
        failures = 0;
        // A file list that arrived during the round has nobody waiting for it yet.
        if (wait > 0 && !(thumbs && (this.files !== files || this.pcBack !== back))) await this.sleep(wait, thumbs);
      } catch (error) {
        if (this.stopped) break;
        const kind = error instanceof ApiError ? error.kind : null;
        if (error instanceof Revoked || kind === "unauthorized") {
          this.halt();
          // Not awaited: whoever handles it stops this engine, which waits for this loop to end.
          this.options.onRevoked();
          break;
        }
        if (signal.aborted) continue;
        failures += 1;
        const full = error instanceof StorageFull;
        if (full) this.trouble = { kind: "storage", detail: null };
        else if (kind === "unreachable") this.trouble = { kind: "pc", detail: null };
        else this.trouble = { kind: "error", detail: error instanceof Error ? error.message : String(error) };
        this.emit();
        await this.sleep(full ? WAIT.long : BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]!);
      }
    }
  }

  /** Works through `items`, a few at a time. The first failure stops the rest and is thrown. */
  private async pool<T>(items: readonly T[], workers: number, going: () => boolean, work: (item: T, at: number) => Promise<void>) {
    let next = 0;
    const failures: unknown[] = [];
    const worker = async () => {
      while (going() && failures.length === 0 && next < items.length) {
        const at = next++;
        await work(items[at]!, at).catch((error: unknown) => failures.push(error));
      }
    };
    this.working += 1;
    this.emit();
    try {
      await Promise.all(Array.from({ length: workers }, worker));
    } finally {
      this.working -= 1;
      this.emit();
    }
    if (failures.length > 0) throw failures[0];
  }

  private async copyRound(): Promise<number> {
    const { signal } = this.abort;
    const since = this.plan ? { epoch: this.plan.epoch, seq: this.plan.seq } : null;
    const response = await unlessAborted(this.options.pc.plan(this.options.session, since), signal);
    if (!response || signal.aborted) return 0;
    // Thumbnails wait while the PC can't be told from whatever else answers at its address; now it can.
    const wasOut = this.trouble?.kind === "pc" || this.lastSyncedAt === null;
    this.trouble = null;
    this.lastSyncedAt = this.now();
    if (wasOut) {
      this.pcBack += 1;
      this.thumbSleeper?.();
    }
    this.disabled = !response.enabled;
    if (!response.enabled) {
      this.emit();
      return WAIT.long;
    }
    const changed = !since || response.full || response.entries.length > 0 || response.removed.length > 0;
    const plan = applyPlan(this.plan, response);
    this.plan = plan;
    if (changed) {
      this.removeStale(plan);
      this.dropHeldInFull();
      this.options.onPlanChanged();
    }

    const heldInFull = this.options.heldInFull;
    const skips = (entry: OfflinePlanEntry) => {
      const key = fileKey(entry);
      return (
        this.leftOut.has(entry.account) ||
        (heldInFull?.(entry) ?? false) ||
        this.impossible.has(key) ||
        (this.cooling.get(key)?.until ?? 0) > this.now()
      );
    };
    const todo = nextDownloads(plan, this.copies, skips, BATCH);
    if (todo.length > 0) {
      await this.pool(todo, this.workers, () => !signal.aborted, (entry) => this.saveCopy(entry, signal));
      return 0;
    }
    this.emit();
    let wait = WAIT.idle;
    if (plan.info.totals.pending > 0) wait = plan.info.paused ? WAIT.pcPaused : WAIT.preparing;
    // A copy being left alone is due again before the next look.
    for (const { until } of this.cooling.values()) if (until > this.now()) wait = Math.min(wait, until - this.now());
    return wait;
  }

  private removeStale(plan: Plan): void {
    const { store } = this.options;
    const held = [...this.loose];
    for (const copy of this.copies.values()) held.push(copy.name);
    for (const name of staleNames(plan, held)) {
      store.remove("copies", name);
      this.loose.delete(name);
      const key = name.slice(0, 16);
      if (this.copies.get(key)?.name === name) this.dropCopy(key);
    }
  }

  private async saveCopy(entry: OfflinePlanEntry, signal: AbortSignal): Promise<void> {
    const { store, pc, session } = this.options;
    const preset = this.plan && presetOf(this.plan, entry);
    if (!preset) return;
    if (store.freeBytes() < entry.bytes + SPARE_BYTES) throw new StorageFull();
    const key = fileKey(entry);
    const part = `${key}.${preset}${PART_SUFFIX}`;
    const source = copySource(session, entry);

    let size: number | null = null;
    this.loose.add(part);
    const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
    this.fetching.add(name);
    this.emit();
    try {
      size = await store.transfer("copies", part, source.uri, source.headers, signal);
    } catch {
      if (signal.aborted) return;
    } finally {
      this.fetching.delete(name);
    }
    // A ready entry carries the copy's exact size. Anything else (a 202's short answer included) needs asking about.
    if (size !== entry.bytes) {
      // If the PC is gone this throws, and what arrived stays for next time.
      const answer = await pc.probe(session, source.uri);
      const status = copyStatus(answer.status);
      if (status === "revoked") throw new Revoked();
      const arrived = size ?? store.size("copies", part);
      // The PC tags a copy with its file's version. An answer without it is something else at the PC's address, and
      // its length matching what arrived must not make it a finished copy.
      const theCopy = status !== "ready" || (answer.etag?.includes(entry.v) ?? false);
      if (status !== "ready" || arrived !== answer.bytes || !theCopy) {
        // A shorter file is the start of the right one; anything else is not worth keeping.
        if (status !== "ready" || arrived > answer.bytes) {
          store.remove("copies", part);
          this.loose.delete(part);
        }
        if (status === "never") this.impossible.add(key);
        else {
          const tries = (this.cooling.get(key)?.tries ?? 0) + 1;
          this.cooling.set(key, { tries, until: this.now() + COPY_RETRY_MS[Math.min(tries, COPY_RETRY_MS.length) - 1]! });
        }
        this.emit();
        return;
      }
      size = arrived;
    }
    const done = copyFileName(key, preset, size);
    store.rename("copies", part, done);
    this.loose.delete(part);
    const old = this.copies.get(key);
    if (old && old.name !== done) store.remove("copies", old.name);
    this.holdCopy(key, { name: done, preset, bytes: size });
    this.cooling.delete(key);
    this.emit();
  }

  private async thumbRound(): Promise<number> {
    const { signal } = this.abort;
    const { store } = this.options;
    const files = this.files;
    if (this.disabled || files.length === 0) return WAIT.idle;
    // Until the PC has answered, or while it doesn't, whatever answers at its address would be kept as thumbnails.
    if (this.trouble?.kind === "pc" || (this.lastSyncedAt === null && this.trouble === null)) return WAIT.idle;
    if (this.rested?.files === files && this.now() < this.rested.until) return WAIT.idle;

    const keys = new Map(files.map((file) => [fileKey(file), file]));
    if (this.tidied !== files) {
      for (const name of this.thumbs) {
        if (keys.has(name)) continue;
        store.remove("thumbs", name);
        this.thumbs.delete(name);
      }
      this.tidied = files;
    }
    const missing = [...keys].filter(([key]) => !this.thumbs.has(key) && (this.thumbSkip.get(key) ?? 0) <= this.now());
    if (missing.length === 0) {
      let until = Infinity;
      for (const at of this.thumbSkip.values()) if (at > this.now()) until = Math.min(until, at);
      this.rested = { files, until };
      this.emit();
      return WAIT.idle;
    }
    // A new file list starts the round again, so thumbnails of new files come first.
    const going = () => !signal.aborted && this.files === files;
    await this.pool(missing, 3, going, async ([key, file], at) => {
      if (at % SPACE_CHECK_EVERY === 0 && store.freeBytes() < SPARE_BYTES) throw new StorageFull();
      await this.saveThumb(key, file, signal);
    });
    return WAIT.idle;
  }

  private async saveThumb(key: string, file: OfflineIndexFile, signal: AbortSignal): Promise<void> {
    const { store, session, pc } = this.options;
    const part = `${key}${PART_SUFFIX}`;
    const source = offlineThumbSource(session, file);
    try {
      // Thumbnails are too small to be worth resuming.
      store.remove("thumbs", part);
      await store.transfer("thumbs", part, source.uri, source.headers, signal);
      store.rename("thumbs", part, key);
      this.thumbs.add(key);
    } catch {
      if (signal.aborted) return;
      store.remove("thumbs", part);
      const { status } = await pc.probe(session, source.uri);
      if (status === 401) throw new Revoked();
      // 404 for a video without a poster, 5xx for one bad file: leave it for a while, not for good.
      this.thumbSkip.set(key, this.now() + (status >= 500 ? 5 : 30) * MINUTE);
    }
    this.emit();
  }

  private compose(): OfflineSyncSnapshot {
    const info = this.plan?.info;
    const pending = info?.totals.pending ?? 0;
    let waiting: OfflineSyncSnapshot["waiting"] = null;
    if (!this.paused && !this.disabled) {
      waiting = this.saving
        ? "battery"
        : (this.condition ?? this.trouble?.kind ?? (this.working === 0 && pending > 0 ? "preparing" : null));
    }
    let phase: OfflineSyncSnapshot["phase"] = this.working > 0 ? "syncing" : "idle";
    if (waiting) phase = "waiting";
    if (this.disabled) phase = "disabled";
    if (this.paused) phase = "paused";
    return {
      phase,
      waiting,
      errorDetail: this.trouble?.detail ?? null,
      pcPaused: info?.paused ?? null,
      etaSeconds: info?.etaSeconds ?? null,
      ffmpeg: info?.ffmpeg ?? true,
      thumbs: { done: Math.min(this.thumbs.size, this.files.length), total: this.files.length },
      copies: {
        done: this.copies.size,
        bytes: this.copiesBytes,
        planned: info ? Math.max(0, info.totals.planned - info.totals.failed - this.leftOutPlanned()) : 0,
        pending,
        failed: (info?.totals.failed ?? 0) + this.impossible.size,
        budgetBytes: info?.budgetBytes ?? 0,
      },
      background: false,
      lastSyncedAt: this.lastSyncedAt,
      current: this.fetching.values().next().value ?? null,
    };
  }

  /**
   * Planned copies that will never come, of accounts kept off this phone or of files it keeps whole elsewhere, so the
   * progress can still finish.
   */
  private leftOutPlanned(): number {
    const held = this.options.heldInFull;
    if ((this.leftOut.size === 0 && !held) || !this.plan) return 0;
    let count = 0;
    for (const entry of this.plan.ordered) if (this.leftOut.has(entry.account) || (held?.(entry) ?? false)) count += 1;
    return count;
  }

  /** Tells the screens at most a few times a second. */
  private emit(): void {
    if (this.emitTimer) return;
    this.publish();
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.publish();
    }, EMIT_MS);
  }

  private publish(): void {
    const next = this.compose();
    if (sameSnapshot(next, this.snapshotValue)) return;
    this.snapshotValue = next;
    for (const listener of this.listeners) listener();
  }
}
