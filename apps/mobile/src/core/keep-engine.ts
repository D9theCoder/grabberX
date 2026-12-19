/**
 * Saves the files `keepPlan` wants onto the phone, whole, while the app is in front: from the PC when it can be reached,
 * from Google Drive when it can't (ADR-37), and not at all for a file this phone downloaded itself. What is held is read
 * from the disk, so an interruption carries on where it stopped.
 */
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { KeepWanted } from "./keep";
import { fileKey, PART_SUFFIX } from "./offline-plan";
import type { SyncCondition } from "./sync-engine";

/** Where a file can be saved from right now, or null when nowhere can give it. */
export type KeepSource = { kind: "url"; uri: string; headers: Record<string, string> } | { kind: "content"; uri: string } | null;

export interface KeepStore {
  list(): string[];
  size(name: string): number;
  /** Downloads into `name`, continuing from the bytes there, and resolves with its size. */
  transfer(name: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<number>;
  /** Copies a file this app can read (Drive's provider) into `name`, and resolves with its size. */
  copyFrom(uri: string, name: string): Promise<number>;
  rename(name: string, to: string): void;
  remove(name: string): void;
  uri(name: string): string;
  freeBytes(): number;
}

interface KeepOptions {
  store: KeepStore;
  sourceOf: (file: OfflineIndexFile) => KeepSource;
  blockedBy?: () => SyncCondition | null;
  now?: () => number;
}

export interface KeepSnapshot {
  /** Files held, and their size. */
  held: number;
  bytes: number;
  /** Files wanted, and how many of them aren't here yet. */
  wanted: number;
  missing: number;
  /** Wanted files that can't be had from anywhere right now. */
  unavailable: number;
  current: string | null;
  waiting: "storage" | SyncCondition | null;
}

const SPARE_BYTES = 200 * 1024 * 1024;
const MINUTE = 60_000;
const RETRY_MS = [MINUTE / 2, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE];
const CONDITION_POLL_MS = 15_000;
const EMIT_MS = 300;

/** `<key>.<bytes>`: the name says what is held, as for the PC's copies. */
const heldName = (key: string, bytes: number) => `${key}.${bytes}`;
const HELD = /^([0-9a-f]{16})\.(\d+)$/;

class StorageFull extends Error {}

export class KeepEngine {
  private readonly held = new Map<string, { name: string; bytes: number }>();
  private wanted: KeepWanted[] = [];
  /** Nothing is dropped before the library has said what is wanted; starting before then would wipe what was kept. */
  private wantedReady = false;
  private workers = 3;
  private stopped = true;
  private hold = false;
  private loop: Promise<void> = Promise.resolve();
  private abort = new AbortController();
  private readonly sleepers = new Set<() => void>();
  /** Something asked for a look while the loop was busy, so its next wait is skipped. */
  private poked = false;
  private readonly cooling = new Map<string, { until: number; tries: number }>();
  private readonly fetching = new Set<string>();
  /** Half-saved files no longer wanted are looked for after the wanted list changes, not every round. */
  private tidyParts = true;
  private waiting: KeepSnapshot["waiting"] = null;
  private unavailable = 0;
  private readonly listeners = new Set<() => void>();
  private snapshotValue: KeepSnapshot = { held: 0, bytes: 0, wanted: 0, missing: 0, unavailable: 0, current: null, waiting: null };
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: KeepOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Reads what is already on the phone. Half-saved files stay, to be continued. */
  load(): void {
    this.held.clear();
    for (const name of this.options.store.list()) {
      const match = HELD.exec(name);
      if (match) this.held.set(match[1]!, { name, bytes: Number(match[2]) });
    }
    this.emit();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.abort = new AbortController();
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort.abort();
    this.wake();
    await this.loop;
  }

  /** Paused, out of sight or in Battery Saver: transfers stop cleanly and carry on later. */
  setHeld(held: boolean): void {
    if (this.hold === held) return;
    this.hold = held;
    if (held) {
      this.abort.abort();
      this.abort = new AbortController();
    }
    this.wake();
  }

  setWorkers(count: number): void {
    this.workers = Math.max(1, Math.min(8, Math.round(count)));
  }

  setWanted(wanted: KeepWanted[]): void {
    this.wanted = wanted;
    this.wantedReady = true;
    this.tidyParts = true;
    this.wake();
    this.emit();
  }

  /** Something changed that may let a file come now: the PC answered, Drive's list arrived. */
  nudge(): void {
    this.cooling.clear();
    this.wake();
  }

  /** The phone's whole copy of a file, when it has one. */
  uriOf(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
    const held = this.held.get(fileKey(file));
    return held ? this.options.store.uri(held.name) : null;
  }

  /** The size of the whole file kept here, when it is. */
  bytesOf(file: Pick<OfflineIndexFile, "id" | "v">): number | null {
    return this.held.get(fileKey(file))?.bytes ?? null;
  }

  has(file: Pick<OfflineIndexFile, "id" | "v">): boolean {
    return this.held.has(fileKey(file));
  }

  /** Removes everything this keeps, for "Clear". What is still wanted comes again unless it is let go of first. */
  clear(): void {
    for (const held of this.held.values()) this.options.store.remove(held.name);
    for (const name of this.options.store.list()) if (name.endsWith(PART_SUFFIX)) this.options.store.remove(name);
    this.held.clear();
    this.emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): KeepSnapshot => this.snapshotValue;

  private wake(): void {
    this.poked = true;
    for (const resolve of [...this.sleepers]) resolve();
  }

  private sleep(ms: number | null): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.poked) {
      this.poked = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        this.sleepers.delete(done);
        resolve();
      };
      this.sleepers.add(done);
      if (ms !== null) timer = setTimeout(done, ms);
    });
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      if (this.hold || !this.wantedReady) {
        await this.sleep(null);
        continue;
      }
      const condition = this.options.blockedBy?.() ?? null;
      if (condition) {
        this.setWaiting(condition);
        await this.sleep(CONDITION_POLL_MS);
        continue;
      }
      const { signal } = this.abort;
      try {
        const wait = await this.round(signal);
        this.setWaiting(null);
        if (wait !== 0) await this.sleep(wait);
      } catch (error) {
        if (this.stopped || signal.aborted) continue;
        if (error instanceof StorageFull) {
          this.setWaiting("storage");
          await this.sleep(5 * MINUTE);
        } else {
          console.warn("Couldn't keep a file on this phone.", error);
          await this.sleep(MINUTE / 2);
        }
      }
    }
  }

  /** Drops what isn't wanted, then saves the next few that are. Resolves with how long to wait, null for until asked. */
  private async round(signal: AbortSignal): Promise<number | null> {
    this.poked = false;
    const keys = new Map(this.wanted.map(({ file }) => [fileKey(file), file]));
    const { store } = this.options;
    for (const [key, held] of [...this.held]) {
      if (keys.has(key)) continue;
      store.remove(held.name);
      this.held.delete(key);
    }
    if (this.tidyParts) {
      this.tidyParts = false;
      for (const name of store.list()) {
        if (name.endsWith(PART_SUFFIX) && !keys.has(name.slice(0, -PART_SUFFIX.length)) && !this.fetching.has(name)) store.remove(name);
      }
    }

    const now = this.now();
    const todo: { key: string; file: OfflineIndexFile; source: Exclude<KeepSource, null> }[] = [];
    let unavailable = 0;
    let soonest: number | null = null;
    for (const [key, file] of keys) {
      if (this.held.has(key)) continue;
      const cool = this.cooling.get(key);
      if (cool && cool.until > now) {
        soonest = Math.min(soonest ?? Infinity, cool.until - now);
        continue;
      }
      const source = this.options.sourceOf(file);
      if (!source) {
        unavailable += 1;
        continue;
      }
      if (todo.length < this.workers * 4) todo.push({ key, file, source });
    }
    this.unavailable = unavailable;
    this.emit();
    if (todo.length === 0) return soonest;

    let next = 0;
    const failures: unknown[] = [];
    const worker = async () => {
      while (!signal.aborted && failures.length === 0 && next < todo.length) {
        const item = todo[next++]!;
        await this.save(item.key, item.file, item.source, signal).catch((error: unknown) => failures.push(error));
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.workers, todo.length) }, worker));
    if (failures.length > 0) throw failures[0];
    return 0;
  }

  private async save(key: string, file: OfflineIndexFile, source: Exclude<KeepSource, null>, signal: AbortSignal): Promise<void> {
    const { store } = this.options;
    if (store.freeBytes() < file.size + SPARE_BYTES) throw new StorageFull();
    const part = `${key}${PART_SUFFIX}`;
    this.fetching.add(part);
    this.emit();
    let size = -1;
    try {
      size =
        source.kind === "url"
          ? await store.transfer(part, source.uri, source.headers, signal)
          : await (async () => {
              // A copy from the provider can't be continued, so it starts over.
              store.remove(part);
              return store.copyFrom(source.uri, part);
            })();
    } catch (error) {
      if (signal.aborted) return;
      console.warn(`Couldn't keep ${file.filename} on this phone.`, error);
    } finally {
      this.fetching.delete(part);
    }
    if (size !== file.size) {
      // A shorter download is the start of the file and stays for next time; anything else is not worth keeping.
      if (size > file.size || source.kind === "content") store.remove(part);
      const tries = (this.cooling.get(key)?.tries ?? 0) + 1;
      this.cooling.set(key, { tries, until: this.now() + RETRY_MS[Math.min(tries, RETRY_MS.length) - 1]! });
      this.emit();
      return;
    }
    const name = heldName(key, size);
    store.rename(part, name);
    this.held.set(key, { name, bytes: size });
    this.cooling.delete(key);
    this.emit();
  }

  private setWaiting(waiting: KeepSnapshot["waiting"]): void {
    if (this.waiting === waiting) return;
    this.waiting = waiting;
    this.emit();
  }

  private compose(): KeepSnapshot {
    let bytes = 0;
    for (const held of this.held.values()) bytes += held.bytes;
    let missing = 0;
    for (const { file } of this.wanted) if (!this.held.has(fileKey(file))) missing += 1;
    const current = this.fetching.values().next().value;
    return {
      held: this.held.size,
      bytes,
      wanted: this.wanted.length,
      missing,
      unavailable: this.unavailable,
      current: current ? (this.nameOf(current) ?? null) : null,
      waiting: this.waiting,
    };
  }

  private nameOf(part: string): string | undefined {
    const key = part.slice(0, -PART_SUFFIX.length);
    return this.wanted.find(({ file }) => fileKey(file) === key)?.file.filename;
  }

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
    const previous = this.snapshotValue;
    if ((Object.keys(next) as (keyof KeepSnapshot)[]).every((key) => next[key] === previous[key])) return;
    this.snapshotValue = next;
    for (const listener of this.listeners) listener();
  }
}
