/**
 * Saves the files `keepPlan` wants onto the phone while the app is in front: from the PC when it can be reached, from
 * Google Drive when it can't (ADR-37), and not at all for a file this phone downloaded itself. A smaller quality is made
 * by the PC, so it waits for the PC. What is held is read from the disk, so an interruption carries on where it stopped.
 */
import type { KeptCopyState, OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import type { KeepWanted } from "./keep";
import { fileKey, PART_SUFFIX } from "./offline-plan";
import type { SyncCondition } from "./sync-engine";

/**
 * Where a file can be saved from right now, or null when nowhere can give it. A `copy` is a smaller quality, which the PC
 * is asked about first: it may still have to make it.
 */
export type KeepSource = { kind: "url" | "copy"; uri: string; headers: Record<string, string> } | { kind: "content"; uri: string } | null;

/** What the PC says of a smaller copy. `state` is null from a PC too old to make one. */
export interface CopyProbe {
  state: KeptCopyState | null;
  bytes: number;
}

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
  sourceOf: (file: OfflineIndexFile, quality: OfflineQuality) => KeepSource;
  probe?: (uri: string) => Promise<CopyProbe>;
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
  /** The PC's grabberX is too old to make the smaller files that are wanted. */
  outdated: boolean;
  current: string | null;
  waiting: "storage" | SyncCondition | null;
}

const SPARE_BYTES = 200 * 1024 * 1024;
const MINUTE = 60_000;
const RETRY_MS = [MINUTE / 2, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE];
const CONDITION_POLL_MS = 15_000;
const EMIT_MS = 300;
/** How soon the PC is asked again for a copy it is making. */
const PREPARING_MS = 4000;
const OUTDATED_MS = 10 * MINUTE;

/** `<key>.<bytes>`, with the quality after it unless it is the original: the name says what is held. */
const named = (key: string, quality: OfflineQuality) => (quality === "original" ? key : `${key}.${quality}`);
const HELD = /^([0-9a-f]{16})\.(\d+)(?:\.(high|balanced|compact))?$/;
const KEY_LENGTH = 16;

interface Held {
  name: string;
  bytes: number;
  quality: OfflineQuality;
}

interface Todo {
  key: string;
  file: OfflineIndexFile;
  quality: OfflineQuality;
  source: Exclude<KeepSource, null>;
}

class StorageFull extends Error {}

export class KeepEngine {
  private readonly held = new Map<string, Held>();
  /** Smaller copies the PC can't make, so the original is kept instead. */
  private readonly refused = new Set<string>();
  private outdatedUntil = 0;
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
  private readonly cooling = new Map<string, { until: number; tries: number; preparing?: boolean }>();
  private readonly fetching = new Set<string>();
  /** Half-saved files no longer wanted are looked for after the wanted list changes, not every round. */
  private tidyParts = true;
  private waiting: KeepSnapshot["waiting"] = null;
  private unavailable = 0;
  private readonly listeners = new Set<() => void>();
  private snapshotValue: KeepSnapshot = { held: 0, bytes: 0, wanted: 0, missing: 0, unavailable: 0, outdated: false, current: null, waiting: null };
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
      if (!match) continue;
      // Two of one file are left when the app was closed in the middle of changing its quality.
      const other = this.held.get(match[1]!);
      if (other) this.options.store.remove(other.name);
      this.held.set(match[1]!, { name, bytes: Number(match[2]), quality: (match[3] as OfflineQuality | undefined) ?? "original" });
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
    this.outdatedUntil = 0;
    this.wake();
  }

  /** The phone's copy of a file, whole or smaller, when it has one. */
  uriOf(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
    const held = this.held.get(fileKey(file));
    return held ? this.options.store.uri(held.name) : null;
  }

  /** The same, only when it is the whole file. One the PC had no need to make smaller is. */
  wholeUriOf(file: Pick<OfflineIndexFile, "id" | "v" | "size">): string | null {
    const held = this.held.get(fileKey(file));
    return held && held.bytes === file.size ? this.options.store.uri(held.name) : null;
  }

  /** The size of what is kept here of a file, when something is. */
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
    const keys = new Map(
      this.wanted.map(({ file, quality = "original" }) => {
        const key = fileKey(file);
        return [key, { file, quality: this.refused.has(named(key, quality)) ? ("original" as const) : quality }];
      }),
    );
    const { store } = this.options;
    for (const [key, held] of [...this.held]) {
      if (keys.has(key)) continue;
      store.remove(held.name);
      this.held.delete(key);
    }
    if (this.tidyParts) {
      this.tidyParts = false;
      const parts = new Set([...keys].map(([key, { quality }]) => named(key, quality)));
      for (const name of store.list()) {
        if (name.endsWith(PART_SUFFIX) && !parts.has(name.slice(0, -PART_SUFFIX.length)) && !this.fetching.has(name)) store.remove(name);
      }
    }

    const now = this.now();
    const todo: Todo[] = [];
    let unavailable = 0;
    let soonest: number | null = null;
    // The PC is asked for a few copies at a time, or an album of thousands would all be made before any is fetched.
    let room = this.workers * 4;
    for (const [key, cool] of this.cooling) if (cool.preparing && cool.until > now && keys.has(key)) room -= 1;
    for (const [key, { file, quality }] of keys) {
      const held = this.held.get(key);
      if (held?.quality === quality) continue;
      const cool = this.cooling.get(key);
      if (cool && cool.until > now) {
        soonest = Math.min(soonest ?? Infinity, cool.until - now);
        continue;
      }
      const source = this.options.sourceOf(file, quality);
      if (!source || (source.kind === "copy" && this.outdatedUntil > now)) {
        if (!held) unavailable += 1;
        // Nothing else says when the PC has been updated.
        if (source) soonest = Math.min(soonest ?? Infinity, this.outdatedUntil - now);
        continue;
      }
      if (todo.length < room) todo.push({ key, file, quality, source });
    }
    this.unavailable = unavailable;
    this.emit();
    if (todo.length === 0) return soonest;

    let next = 0;
    const failures: unknown[] = [];
    const worker = async () => {
      while (!signal.aborted && failures.length === 0 && next < todo.length) {
        const item = todo[next++]!;
        await this.save(item, signal).catch((error: unknown) => failures.push(error));
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.workers, todo.length) }, worker));
    if (failures.length > 0) throw failures[0];
    return 0;
  }

  private cool(key: string): void {
    const tries = (this.cooling.get(key)?.tries ?? 0) + 1;
    this.cooling.set(key, { tries, until: this.now() + RETRY_MS[Math.min(tries, RETRY_MS.length) - 1]! });
    this.emit();
  }

  /** The size of a smaller copy once the PC has it, or null when it can't be fetched now. */
  private async sizeOfCopy({ key, quality }: Todo, uri: string, signal: AbortSignal): Promise<number | null> {
    const probe = await this.options.probe?.(uri).catch(() => undefined);
    if (signal.aborted) return null;
    if (probe?.state === "ready" && probe.bytes > 0) {
      this.outdatedUntil = 0;
      return probe.bytes;
    }
    if (probe?.state === "preparing") this.cooling.set(key, { tries: 0, until: this.now() + PREPARING_MS, preparing: true });
    else if (probe?.state === "refused") this.refused.add(named(key, quality));
    else if (probe?.state === null) this.outdatedUntil = this.now() + OUTDATED_MS;
    else this.cool(key);
    this.emit();
    return null;
  }

  private async save(item: Todo, signal: AbortSignal): Promise<void> {
    const { key, file, quality, source } = item;
    const { store } = this.options;
    const expected = source.kind === "copy" ? await this.sizeOfCopy(item, source.uri, signal) : file.size;
    if (expected === null) return;
    if (store.freeBytes() < expected + SPARE_BYTES) throw new StorageFull();
    const part = `${named(key, quality)}${PART_SUFFIX}`;
    this.fetching.add(part);
    this.emit();
    let size = -1;
    try {
      size =
        source.kind !== "content"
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
    if (size !== expected) {
      // A shorter download is the start of the file and stays for next time; anything else is not worth keeping.
      if (size > expected || source.kind === "content") store.remove(part);
      this.cool(key);
      return;
    }
    const name = named(`${key}.${size}`, quality);
    const before = this.held.get(key);
    store.rename(part, name);
    this.held.set(key, { name, bytes: size, quality });
    if (before && before.name !== name) store.remove(before.name);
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
      outdated: this.outdatedUntil > this.now(),
      current: current ? (this.nameOf(current) ?? null) : null,
      waiting: this.waiting,
    };
  }

  private nameOf(part: string): string | undefined {
    const key = part.slice(0, KEY_LENGTH);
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
