import type { OfflineIndexFile, OfflinePlanEntry, OfflinePlanResponse } from "@/lib/offline";
import type { OfflineSyncSnapshot } from "@/lib/offline-sync";
import { ApiError, copySource, offlineThumbSource } from "./api";
import type { Session } from "./api";
import { applyPlan, copyFileName, copyStatus, fileKey, nextDownloads, PART_SUFFIX, presetOf, readCopies, staleNames } from "./offline-plan";
import type { HeldCopy, Plan } from "./offline-plan";

export type Folder = "copies" | "thumbs";

/** The phone's disk and network transfers, so the engine itself runs anywhere. */
export interface SyncStore {
  list(folder: Folder): string[];
  size(folder: Folder, name: string): number;
  /**
   * Downloads into `name`, continuing from the bytes already there, and resolves with the file's size.
   * Rejects when the PC answers with an error status or the connection breaks, keeping what arrived.
   */
  transfer(folder: Folder, name: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<number>;
  rename(folder: Folder, name: string, to: string): void;
  remove(folder: Folder, name: string): void;
  uri(folder: Folder, name: string): string;
  freeBytes(): number;
}

export interface SyncPc {
  plan(session: Session, since: { epoch: string; seq: number } | null): Promise<OfflinePlanResponse>;
  /** Asks what the PC would answer for a copy, without downloading it. */
  probe(session: Session, url: string): Promise<{ status: number; bytes: number }>;
}

export interface SyncOptions {
  session: Session;
  store: SyncStore;
  pc: SyncPc;
  /** The PC's plan changed, so its file list probably did too. */
  onPlanChanged: () => void;
  onRevoked: () => void;
  now?: () => number;
}

const COPY_WORKERS = 2;
const THUMB_WORKERS = 3;
/** How many copies are taken before the PC is asked what is new. */
const BATCH = 25;
const WAIT_PREPARING_MS = 5000;
const WAIT_PC_PAUSED_MS = 15_000;
const WAIT_IDLE_MS = 60_000;
const WAIT_DISABLED_MS = 5 * 60_000;
const WAIT_STORAGE_MS = 5 * 60_000;
const BACKOFF_MS = [3000, 6000, 12_000, 24_000, 48_000, 60_000];
const COPY_RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000];
/** Room left for the rest of the phone. */
const SPARE_BYTES = 200 * 1024 * 1024;
const EMIT_MS = 300;
/** Asking the disk how full it is blocks the app, so thumbnails, which are tiny, ask only now and then. */
const SPACE_CHECK_EVERY = 25;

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
};

class StorageFull extends Error {}
class Revoked extends Error {}

type Trouble = { kind: "pc" | "storage" | "error"; detail: string | null };

/**
 * Keeps the phone's saved thumbnails and copies matching the PC, for as long as the app is in front, without being
 * asked. One loop collects the copies in the PC's plan, the other the thumbnails; neither waits for the other.
 * What the phone holds is read from its disk, so any interruption carries on where it stopped.
 */
export class SyncEngine {
  private snapshotValue = INITIAL_SYNC;
  private readonly listeners = new Set<() => void>();
  private readonly copies = new Map<string, HeldCopy>();
  private readonly thumbs = new Set<string>();
  private files: OfflineIndexFile[] = [];
  /** The list whose leftover thumbnails have been cleared away. */
  private tidied: OfflineIndexFile[] | null = null;
  private plan: Plan | null = null;

  private stopped = true;
  private paused = false;
  private foreground = true;
  private abort = new AbortController();
  private loops: Promise<unknown> = Promise.resolve();
  private readonly sleepers = new Set<() => void>();
  private thumbSleeper: (() => void) | null = null;

  private disabled = false;
  private copying = false;
  private thumbing = false;
  private trouble: Trouble | null = null;
  private lastSyncedAt: number | null = null;
  /** Copies left alone for a while, by key. */
  private readonly cooling = new Map<string, { until: number; tries: number }>();
  /** Copies the PC says it can't make, by key. */
  private readonly impossible = new Set<string>();
  private readonly thumbSkip = new Map<string, number>();
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: SyncOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Reads what is already on the phone, so it can be shown before the PC is asked anything. */
  load(): void {
    this.copies.clear();
    for (const [key, copy] of readCopies(this.options.store.list("copies"))) this.copies.set(key, copy);
    this.thumbs.clear();
    for (const name of this.options.store.list("thumbs")) {
      if (!name.endsWith(PART_SUFFIX)) this.thumbs.add(name);
    }
    this.emit();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.abort = new AbortController();
    this.loops = Promise.all([this.loop(() => this.copyRound(), "copy"), this.loop(() => this.thumbRound(), "thumb")]);
    this.emit();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort.abort();
    this.wake();
    await this.loops;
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

  private interrupt(): void {
    if (this.paused || !this.foreground) {
      this.abort.abort();
      this.abort = new AbortController();
    }
    this.wake();
    this.emit();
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
    this.files = files;
    this.thumbSleeper?.();
    this.emit();
  }

  thumbUri(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
    const key = fileKey(file);
    return this.thumbs.has(key) ? this.options.store.uri("thumbs", key) : null;
  }

  copyUri(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
    const copy = this.copies.get(fileKey(file));
    return copy ? this.options.store.uri("copies", copy.name) : null;
  }

  /** Drops what is saved for files that were just deleted. */
  forget(files: readonly Pick<OfflineIndexFile, "id" | "v">[]): void {
    for (const file of files) {
      const key = fileKey(file);
      const copy = this.copies.get(key);
      if (copy) this.options.store.remove("copies", copy.name);
      this.copies.delete(key);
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

  private get active(): boolean {
    return !this.stopped && !this.paused && this.foreground;
  }

  private sleep(ms: number | null, onThumbWork = false): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) {
        resolve();
        return;
      }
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
  private async loop(round: () => Promise<number>, kind: "copy" | "thumb"): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      if (!this.active) {
        await this.sleep(null);
        continue;
      }
      const { signal } = this.abort;
      const files = this.files;
      try {
        const wait = await round();
        failures = 0;
        // A file list that arrived during the round has nobody waiting for it yet.
        if (wait > 0 && !(kind === "thumb" && this.files !== files)) await this.sleep(wait, kind === "thumb");
      } catch (error) {
        if (this.stopped) break;
        if (error instanceof Revoked || (error instanceof ApiError && error.kind === "unauthorized")) {
          this.stopped = true;
          this.abort.abort();
          this.wake();
          // Not awaited: whoever handles it stops this engine, which waits for this loop to end.
          this.options.onRevoked();
          break;
        }
        if (signal.aborted) continue;
        failures += 1;
        if (error instanceof StorageFull) {
          this.trouble = { kind: "storage", detail: null };
          this.emit();
          await this.sleep(WAIT_STORAGE_MS);
          continue;
        }
        if (error instanceof ApiError && error.kind === "unreachable") this.trouble = { kind: "pc", detail: null };
        else this.trouble = { kind: "error", detail: error instanceof Error ? error.message : String(error) };
        this.emit();
        await this.sleep(BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]!);
      }
    }
  }

  private async copyRound(): Promise<number> {
    const { signal } = this.abort;
    const since = this.plan ? { epoch: this.plan.epoch, seq: this.plan.seq } : null;
    const response = await this.options.pc.plan(this.options.session, since);
    if (signal.aborted) return 0;
    this.trouble = null;
    this.lastSyncedAt = this.now();
    this.disabled = !response.enabled;
    if (!response.enabled) {
      this.emit();
      return WAIT_DISABLED_MS;
    }
    const changed = !since || response.full || response.entries.length > 0 || response.removed.length > 0;
    this.plan = applyPlan(this.plan, response);
    if (changed) {
      this.removeStale(this.plan);
      this.options.onPlanChanged();
    }

    const todo = nextDownloads(this.plan, this.copies, (entry) => this.skips(entry), BATCH);
    if (todo.length === 0) {
      this.emit();
      let wait = WAIT_IDLE_MS;
      if (this.plan.info.totals.pending > 0) wait = this.plan.info.paused ? WAIT_PC_PAUSED_MS : WAIT_PREPARING_MS;
      // A copy being left alone is due again before the next look.
      for (const { until } of this.cooling.values()) {
        if (until > this.now()) wait = Math.min(wait, until - this.now());
      }
      return wait;
    }

    this.copying = true;
    this.emit();
    let next = 0;
    let failure: unknown = null;
    const worker = async () => {
      while (!signal.aborted && failure === null) {
        const entry = todo[next++];
        if (!entry) return;
        try {
          await this.saveCopy(entry, signal);
        } catch (error) {
          failure ??= error;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: COPY_WORKERS }, worker));
    } finally {
      this.copying = false;
      this.emit();
    }
    if (failure !== null) throw failure;
    return 0;
  }

  private removeStale(plan: Plan): void {
    const { store } = this.options;
    for (const name of staleNames(plan, store.list("copies"))) {
      store.remove("copies", name);
      const key = name.slice(0, 16);
      if (this.copies.get(key)?.name === name) this.copies.delete(key);
    }
  }

  private skips(entry: OfflinePlanEntry): boolean {
    const key = fileKey(entry);
    return this.impossible.has(key) || (this.cooling.get(key)?.until ?? 0) > this.now();
  }

  private cool(key: string): void {
    const tries = (this.cooling.get(key)?.tries ?? 0) + 1;
    this.cooling.set(key, { tries, until: this.now() + COPY_RETRY_MS[Math.min(tries, COPY_RETRY_MS.length) - 1]! });
  }

  private async saveCopy(entry: OfflinePlanEntry, signal: AbortSignal): Promise<void> {
    const { store, pc, session } = this.options;
    const preset = this.plan && presetOf(this.plan, entry.kind);
    if (!preset) return;
    if (store.freeBytes() < entry.bytes + SPARE_BYTES) throw new StorageFull();
    const key = fileKey(entry);
    const part = `${key}.${preset}${PART_SUFFIX}`;
    const source = copySource(session, entry);

    let size: number | null = null;
    try {
      size = await store.transfer("copies", part, source.uri, source.headers, signal);
    } catch {
      if (signal.aborted) return;
    }
    // A ready entry carries the copy's exact size. Anything else (a 202's short answer included) needs asking about.
    if (size !== entry.bytes) {
      // If the PC is gone this throws, and what arrived stays for next time.
      const answer = await pc.probe(session, source.uri);
      const status = copyStatus(answer.status);
      if (status === "revoked") throw new Revoked();
      const arrived = size ?? store.size("copies", part);
      if (status !== "ready" || arrived !== answer.bytes) {
        // A shorter file is the start of the right one; anything else is not worth keeping.
        if (status !== "ready" || arrived > answer.bytes) store.remove("copies", part);
        if (status === "never") this.impossible.add(key);
        else this.cool(key);
        this.emit();
        return;
      }
      size = arrived;
    }
    const name = copyFileName(key, preset, size);
    store.rename("copies", part, name);
    const old = this.copies.get(key);
    if (old && old.name !== name) store.remove("copies", old.name);
    this.copies.set(key, { name, preset, bytes: size });
    this.cooling.delete(key);
    this.emit();
  }

  private async thumbRound(): Promise<number> {
    const { signal } = this.abort;
    const { store, session, pc } = this.options;
    const files = this.files;
    if (this.disabled || files.length === 0) return WAIT_IDLE_MS;

    const keys = new Map(files.map((file) => [fileKey(file), file]));
    // Reading a folder of thousands of thumbnails stalls the app, so only a new list pays for it.
    if (this.tidied !== files) {
      for (const name of store.list("thumbs")) {
        const key = name.endsWith(PART_SUFFIX) ? name.slice(0, -PART_SUFFIX.length) : name;
        if (keys.has(key) && key === name) continue;
        store.remove("thumbs", name);
        this.thumbs.delete(name);
      }
      this.tidied = files;
    }
    const missing = [...keys].filter(([key]) => !this.thumbs.has(key) && (this.thumbSkip.get(key) ?? 0) <= this.now());
    if (missing.length === 0) {
      this.emit();
      return WAIT_IDLE_MS;
    }

    this.thumbing = true;
    this.emit();
    let next = 0;
    let failure: unknown = null;
    const worker = async () => {
      // A new file list starts the round again, so thumbnails of new files come first.
      while (!signal.aborted && failure === null && this.files === files) {
        const at = next++;
        const item = missing[at];
        if (!item) return;
        const [key, file] = item;
        if (at % SPACE_CHECK_EVERY === 0 && store.freeBytes() < SPARE_BYTES) {
          failure = new StorageFull();
          return;
        }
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
          try {
            const { status } = await pc.probe(session, source.uri);
            if (status === 401) throw new Revoked();
            // 404 for a video without a poster, 5xx for one bad file: leave it for a while, not for good.
            this.thumbSkip.set(key, this.now() + (status >= 500 ? 5 : 30) * 60_000);
          } catch (error) {
            failure ??= error;
          }
        }
        this.emit();
      }
    };
    try {
      await Promise.all(Array.from({ length: THUMB_WORKERS }, worker));
    } finally {
      this.thumbing = false;
      this.emit();
    }
    if (failure !== null) throw failure;
    return WAIT_IDLE_MS;
  }

  private compose(): OfflineSyncSnapshot {
    const info = this.plan?.info;
    const failed = (info?.totals.failed ?? 0) + this.impossible.size;
    const pending = info?.totals.pending ?? 0;
    let bytes = 0;
    for (const copy of this.copies.values()) bytes += copy.bytes;
    let phase: OfflineSyncSnapshot["phase"] = "idle";
    let waiting: OfflineSyncSnapshot["waiting"] = null;
    if (this.paused) phase = "paused";
    else if (this.disabled) phase = "disabled";
    else if (this.trouble) {
      phase = "waiting";
      waiting = this.trouble.kind;
    } else if (this.copying || this.thumbing) phase = "syncing";
    else if (pending > 0) {
      phase = "waiting";
      waiting = "preparing";
    }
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
        bytes,
        planned: info ? Math.max(0, info.totals.planned - info.totals.failed) : 0,
        pending,
        failed,
        budgetBytes: info?.budgetBytes ?? 0,
      },
      background: false,
      lastSyncedAt: this.lastSyncedAt,
    };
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
    if (JSON.stringify(next) === JSON.stringify(this.snapshotValue)) return;
    this.snapshotValue = next;
    for (const listener of this.listeners) listener();
  }
}
