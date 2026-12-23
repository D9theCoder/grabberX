/**
 * Saves the files `keepPlan` wants onto the phone while `state/saving.ts` lets it: from the PC when it can be reached, from
 * Google Drive when it can't (ADR-37), and not at all for a file this phone downloaded itself. A smaller quality is made
 * by the PC, so it waits for the PC. What is held is read from the disk, so an interruption carries on where it stopped.
 */
import { AT_ONCE_MAX } from "@grabberx/shared/lib/at-once";
import type { KeptCopyState, OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import type { KeepReason, KeepWanted } from "./keep";
import { fileKey, PART_SUFFIX } from "./file-key";
import type { SaveCondition } from "./thumb-engine";

/**
 * Where a file can be saved from right now, or null when nowhere can give it. A `copy` is a smaller quality, which the PC
 * is asked about first: it may still have to make it.
 */
export type KeepSource = { kind: "url" | "copy"; uri: string; headers: Record<string, string> } | { kind: "content"; uri: string } | null;

/**
 * What the PC says of a smaller copy. `state` is null when the answer doesn't say, which a PC too old to make one gives
 * with a 404, and anything in the way (a 500, a 401, a moved file) gives too. `retryAfterMs` is how long the PC said to
 * wait before asking again.
 */
export interface CopyProbe {
  state: KeptCopyState | null;
  bytes: number;
  status: number;
  retryAfterMs?: number;
}

export interface KeepStore {
  list(): string[];
  size(name: string): number;
  /** Downloads into `name`, continuing from the bytes there, and resolves with its size. */
  transfer(name: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<number>;
  /** Copies a file this app can read (Drive's provider) into `name`, and resolves with its size. */
  copyFrom(uri: string, name: string): Promise<number>;
  /** What the engine noted for itself last time (when each file went missing from the list), or null. */
  readNotes?(): string | null;
  /** Null forgets them. */
  writeNotes?(text: string | null): void;
  rename(name: string, to: string): void;
  remove(name: string): void;
  uri(name: string): string;
  freeBytes(): number;
}

interface KeepOptions {
  store: KeepStore;
  sourceOf: (file: OfflineIndexFile, quality: OfflineQuality) => KeepSource;
  probe?: (uri: string) => Promise<CopyProbe>;
  blockedBy?: () => SaveCondition | null;
  /** Nothing that is here is let go of, for a job with the app closed: that is decided where the person can see it. */
  onlyAdds?: boolean;
  now?: () => number;
}

export interface KeepSnapshot {
  /** Files held, and their size. */
  held: number;
  bytes: number;
  /** Of those, the files held only because they were opened, and their size: a cache, cleared apart from the rest. */
  openedHeld: number;
  openedBytes: number;
  /** Files wanted, and how many of them aren't here yet. */
  wanted: number;
  missing: number;
  /** Wanted files that can't be had from anywhere right now. */
  unavailable: number;
  /** Files that failed and are left alone for a while. */
  resting: number;
  /** The PC's grabberX is too old to make the smaller files that are wanted. */
  outdated: boolean;
  current: string | null;
  waiting: "storage" | SaveCondition | null;
}

const SPARE_BYTES = 200 * 1024 * 1024;
const MINUTE = 60_000;
const RETRY_MS = [MINUTE / 2, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE];
const CONDITION_POLL_MS = 15_000;
const EMIT_MS = 300;
/** The PC is asked for this many smaller copies at a time at most: it makes one or two at once, however many wait. */
const COPIES_AT_ONCE = 32;
/** Google Drive slows an account down that asks for many files at once, and each is decrypted on this phone. */
const DRIVE_AT_ONCE = 8;
/** How soon the PC is asked again for a copy it is making, doubling each time it still is, up to the most. */
const PREPARING_MS = 4000;
const PREPARING_MAX_MS = MINUTE;
/**
 * A copy the PC is making holds one of the few places asked for at once for this long. After that (the PC may be
 * waiting to try a video again) it is still asked about now and then, but the next files get their turn.
 */
const PREPARING_SLOT_MS = 2 * MINUTE;
/** A PC that asks to be left alone for longer than this isn't working on the copy, so it holds no place at all. */
const PREPARING_LONG_MS = 15_000;
const RETRY_AFTER_MAX_MS = 60 * MINUTE;
const OUTDATED_MS = 10 * MINUTE;
/** A quality the PC couldn't make (no ffmpeg, say) is asked for again after this, in case it can now. */
const REFUSED_MS = 30 * MINUTE;
/** This many files in a row that the copy route answers with a bare 404 means the PC has no such route. */
const OLD_PC_MISSES = 3;
/**
 * A kept file the list no longer has, though nobody let it go, stays this long first: its account may be on a drive the
 * PC hasn't mounted, or one list may have come short. Letting a file go, or deleting it here, takes it at once.
 */
export const MISSING_GRACE_MS = 7 * 24 * 60 * MINUTE;

/** `<key>.<bytes>`, with the quality after it unless it is the original: the name says what is held. */
const named = (key: string, quality: OfflineQuality) => (quality === "original" ? key : `${key}.${quality}`);
const HELD = /^([0-9a-f]{16})\.(\d+)(?:\.(high|balanced|compact))?$/;
const KEY_LENGTH = 16;
/** What a half-saved file is part of, without the size that a smaller copy's name also has. */
const partOf = (name: string) => name.slice(0, -PART_SUFFIX.length).replace(/\.\d+(?=\.|$)/, "");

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

/** The job's result, or -1 as soon as `signal` aborts; the job itself goes on, and its result is then ignored. */
function untilAborted(job: Promise<number>, signal: AbortSignal): Promise<number> {
  if (signal.aborted) {
    job.catch(() => {});
    return Promise.resolve(-1);
  }
  return new Promise((resolve, reject) => {
    const give = () => resolve(-1);
    signal.addEventListener("abort", give, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener("abort", give));
  });
}

export class KeepEngine {
  private readonly held = new Map<string, Held>();
  /** A second file of one key, left when the app was closed while its quality changed; settled once it is known which is wanted. */
  private readonly spare = new Map<string, Held>();
  /** Smaller copies the PC can't make, so the original is kept instead, with when to ask again. */
  private readonly refused = new Map<string, number>();
  private outdatedUntil = 0;
  /** Files whose copy the route answered with a bare 404, in a row. */
  private readonly plainMisses = new Set<string>();
  /** When each held file stopped being wanted without being let go of, by key. Kept on the disk with the files. */
  private readonly missingSince = new Map<string, number>();
  /** Files let go of on purpose, by key: these go as soon as they aren't wanted, and are forgotten once gone. */
  private readonly released = new Set<string>();
  /**
   * Why each file is (or was last) wanted, by key. A held file no longer in the list keeps its reason while it waits, so
   * an opened file still counts, and is cleared, with the opened files. Kept on the disk for those that wait.
   */
  private readonly reasons = new Map<string, KeepReason>();
  private wanted: KeepWanted[] = [];
  private wantedKeys = new Set<string>();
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
  private readonly cooling = new Map<string, { until: number; tries: number; preparing?: { since: number; waits: boolean } }>();
  private readonly fetching = new Set<string>();
  /**
   * The half-saved smaller copies, by key and quality. The PC may have made one again since, and the rest of the new one
   * doesn't fit the start of the old one, so its size is in its name and another size starts over.
   */
  private readonly halves = new Map<string, string>();
  /** The room the files on their way still need, each counted whole until it is here. */
  private reserved = 0;
  /** Half-saved files no longer wanted are looked for after the wanted list changes, not every round. */
  private tidyParts = true;
  private waiting: KeepSnapshot["waiting"] = null;
  private unavailable = 0;
  private resting = 0;
  private readonly listeners = new Set<() => void>();
  private snapshotValue: KeepSnapshot = { held: 0, bytes: 0, openedHeld: 0, openedBytes: 0, wanted: 0, missing: 0, unavailable: 0, resting: 0, outdated: false, current: null, waiting: null };
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: KeepOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Reads what is already on the phone. Half-saved files stay, to be continued. */
  load(preloaded?: { names?: readonly string[]; notes?: string | null }): void {
    this.held.clear();
    this.spare.clear();
    this.reasons.clear();
    for (const name of preloaded?.names ?? this.options.store.list()) {
      const match = HELD.exec(name);
      if (!match) continue;
      const key = match[1]!;
      const entry: Held = { name, bytes: Number(match[2]), quality: (match[3] as OfflineQuality | undefined) ?? "original" };
      // Two of one file are left when the app was closed in the middle of changing its quality. Which one is wanted
      // is known only once the library says, so both stay until then.
      if (!this.held.has(key)) this.held.set(key, entry);
      else {
        const before = this.spare.get(key);
        if (before) this.options.store.remove(before.name);
        this.spare.set(key, entry);
      }
    }
    this.readNotes(preloaded && "notes" in preloaded ? preloaded.notes : undefined);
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
    this.workers = Math.max(1, Math.min(AT_ONCE_MAX, Math.round(count)));
  }

  /**
   * `released` names, by key, files that were let go of on purpose (a pin taken off, an account no longer kept): those go
   * at once. Anything else that stops being wanted waits first; see MISSING_GRACE_MS.
   */
  setWanted(wanted: KeepWanted[], released: Iterable<string> = []): void {
    const keys = new Set<string>();
    let back = false;
    for (const { file, reason } of wanted) {
      const key = fileKey(file);
      keys.add(key);
      this.released.delete(key);
      this.reasons.set(key, reason);
      if (this.missingSince.delete(key)) back = true;
    }
    // Noted now and not in the next round, or an app closed in between would count its time from before.
    if (back) this.saveNotes();
    // One on its way is held in a moment, and is then cleared with its own kind.
    const coming = new Set([...this.fetching].map((part) => part.slice(0, KEY_LENGTH)));
    for (const key of [...this.reasons.keys()]) if (!keys.has(key) && !this.held.has(key) && !coming.has(key)) this.reasons.delete(key);
    for (const key of released) this.released.add(key);
    this.wanted = wanted;
    this.wantedKeys = keys;
    this.wantedReady = true;
    this.tidyParts = true;
    this.wake();
    this.emit();
  }

  /** These files were deleted here, so what is kept of them goes at once. */
  release(files: readonly Pick<OfflineIndexFile, "id" | "v">[]): void {
    if (files.length === 0) return;
    for (const file of files) this.released.add(fileKey(file));
    this.wake();
  }

  /**
   * An album was renamed: what is kept of its files moves to their new keys, so nothing is fetched again and nothing
   * waits as missing under the old name.
   */
  rekey(pairs: readonly (readonly [from: string, to: string])[]): void {
    const { store } = this.options;
    let moved = false;
    for (const [from, to] of pairs) {
      const held = this.held.get(from);
      if (!held || from === to || this.held.has(to)) continue;
      const name = `${to}${held.name.slice(from.length)}`;
      try {
        store.rename(held.name, name);
      } catch (error) {
        console.warn("Couldn't move a kept file to its album's new name.", error);
        continue;
      }
      this.held.delete(from);
      this.held.set(to, { ...held, name });
      this.missingSince.delete(from);
      const reason = this.reasons.get(from);
      this.reasons.delete(from);
      if (reason) this.reasons.set(to, reason);
      const spare = this.spare.get(from);
      if (spare) {
        this.spare.delete(from);
        store.remove(spare.name);
      }
      moved = true;
    }
    if (!moved) return;
    this.saveNotes();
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

  /** Why what is held of a file is here: null when nothing is, or the library hasn't said yet. */
  reasonOf(file: Pick<OfflineIndexFile, "id" | "v">): KeepReason | null {
    const key = fileKey(file);
    return this.held.has(key) ? (this.reasons.get(key) ?? null) : null;
  }

  has(file: Pick<OfflineIndexFile, "id" | "v">): boolean {
    return this.held.has(fileKey(file));
  }

  /**
   * Removes everything this keeps, for "Clear". What is still wanted is saved again, unless `stop` says it isn't wanted
   * any more: the choices that wanted it are changed too, but that reaches this a moment later. Files kept for the reason
   * `except` names stay, whole or on their way, and stay wanted, and so, with `stop`, do the wanted files `alsoKeep`
   * names: ones the changed choices will still want, which would otherwise be deleted only to be fetched again.
   */
  clear(stop = false, except?: KeepReason, alsoKeep?: (file: OfflineIndexFile) => boolean): void {
    // A file being saved now would otherwise be put back once it is whole.
    this.abort.abort();
    this.abort = new AbortController();
    const stays = new Set<string>();
    if (except) for (const [key, reason] of this.reasons) if (reason === except) stays.add(key);
    if (stop) {
      if (alsoKeep) for (const { file } of this.wanted) if (alsoKeep(file)) stays.add(fileKey(file));
      for (const { file } of this.wanted) {
        const key = fileKey(file);
        if (!stays.has(key)) this.released.add(key);
      }
      this.keepWanting(({ file }) => stays.has(fileKey(file)));
    }
    const { store } = this.options;
    for (const [key, held] of [...this.held]) {
      if (stays.has(key)) continue;
      store.remove(held.name);
      this.held.delete(key);
      this.missingSince.delete(key);
      if (!this.wantedKeys.has(key)) this.reasons.delete(key);
    }
    for (const [key, spare] of [...this.spare]) {
      if (stays.has(key)) continue;
      store.remove(spare.name);
      this.spare.delete(key);
    }
    for (const name of store.list()) if (name.endsWith(PART_SUFFIX) && !stays.has(name.slice(0, KEY_LENGTH))) store.remove(name);
    this.saveNotes();
    this.tidyParts = true;
    this.wake();
    this.emit();
  }

  /**
   * Lets go at once of every file kept only for `reason`, for clearing one kind (opened files) apart from the rest, those
   * waiting after they left the list included. The choices that wanted them are changed too, but that reaches this a
   * moment later. A file wanted for another reason as well is wanted for that one, so it stays.
   */
  forget(reason: KeepReason): void {
    let changed = false;
    for (const [key, why] of this.reasons) {
      if (why !== reason || (!this.wantedKeys.has(key) && !this.held.has(key))) continue;
      this.released.add(key);
      changed = true;
    }
    if (!changed) return;
    this.keepWanting((item) => item.reason !== reason);
    this.tidyParts = true;
    this.wake();
    this.emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): KeepSnapshot => this.snapshotValue;

  private keepWanting(stays: (item: KeepWanted) => boolean): void {
    this.wanted = this.wanted.filter(stays);
    this.wantedKeys = new Set(this.wanted.map(({ file }) => fileKey(file)));
  }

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

  private isRefused(name: string, now: number): boolean {
    const until = this.refused.get(name);
    if (until === undefined) return false;
    if (until > now) return true;
    this.refused.delete(name);
    return false;
  }

  private readNotes(preloaded?: string | null): void {
    this.missingSince.clear();
    try {
      const text = preloaded !== undefined ? preloaded : this.options.store.readNotes?.();
      if (!text) return;
      const { missingSince, opened } = JSON.parse(text) as { missingSince?: unknown; opened?: unknown };
      if (typeof missingSince !== "object" || missingSince === null) return;
      for (const [key, at] of Object.entries(missingSince)) {
        if (this.held.has(key) && typeof at === "number" && Number.isFinite(at)) this.missingSince.set(key, at);
      }
      if (Array.isArray(opened)) for (const key of opened) if (typeof key === "string" && this.missingSince.has(key)) this.reasons.set(key, "opened");
    } catch (error) {
      console.warn("Couldn't read what the kept files noted.", error);
    }
  }

  private saveNotes(): void {
    try {
      // Those waiting that were kept because they were opened, so they still count as opened after a restart.
      const opened = [...this.missingSince.keys()].filter((key) => this.reasons.get(key) === "opened");
      const notes = { missingSince: Object.fromEntries(this.missingSince), ...(opened.length > 0 ? { opened } : {}) };
      this.options.store.writeNotes?.(this.missingSince.size > 0 ? JSON.stringify(notes) : null);
    } catch (error) {
      console.warn("Couldn't note which kept files are missing from the list.", error);
    }
  }

  /** Drops what isn't wanted, then saves the next few that are. Resolves with how long to wait, null for until asked. */
  private async round(signal: AbortSignal): Promise<number | null> {
    this.poked = false;
    const now = this.now();
    const keys = new Map(
      this.wanted.map(({ file, quality = "original" }) => {
        const key = fileKey(file);
        return [key, { file, quality: this.isRefused(named(key, quality), now) ? ("original" as const) : quality }];
      }),
    );
    const { store } = this.options;
    // The one of two copies that is in the quality wanted stays; for a file no longer wanted, the first one does.
    for (const [key, spare] of [...this.spare]) {
      const held = this.held.get(key);
      const want = keys.get(key)?.quality;
      const swap = !held || (want !== undefined && spare.quality === want && held.quality !== want);
      if (held) store.remove(swap ? held.name : spare.name);
      if (swap) this.held.set(key, spare);
      this.spare.delete(key);
    }
    let soonest: number | null = null;
    let notesChanged = false;
    for (const [key, held] of this.options.onlyAdds ? [] : [...this.held]) {
      if (keys.has(key)) continue;
      if (!this.released.has(key)) {
        let since = this.missingSince.get(key);
        if (since === undefined || since > now) {
          since = now;
          this.missingSince.set(key, since);
          notesChanged = true;
        }
        const left = since + MISSING_GRACE_MS - now;
        if (left > 0) {
          soonest = Math.min(soonest ?? Infinity, left);
          continue;
        }
      }
      store.remove(held.name);
      this.held.delete(key);
      this.released.delete(key);
      this.reasons.delete(key);
      if (this.missingSince.delete(key)) notesChanged = true;
    }
    for (const key of [...this.missingSince.keys()]) {
      if (this.held.has(key)) continue;
      this.missingSince.delete(key);
      notesChanged = true;
    }
    if (notesChanged) this.saveNotes();
    if (this.tidyParts && !this.options.onlyAdds) {
      this.tidyParts = false;
      const parts = new Set([...keys].filter(([key, { quality }]) => this.held.get(key)?.quality !== quality).map(([key, { quality }]) => named(key, quality)));
      this.halves.clear();
      for (const name of store.list()) {
        if (!name.endsWith(PART_SUFFIX)) continue;
        const id = partOf(name);
        if (parts.has(id) && !this.halves.has(id)) this.halves.set(id, name);
        else if (!this.fetching.has(name)) store.remove(name);
      }
    }

    const todo: Todo[] = [];
    let unavailable = 0;
    let resting = 0;
    // The PC is asked for a few copies at a time, or an album of thousands would all be made before any is fetched.
    const room = this.workers * 4;
    let copyRoom = Math.min(room, COPIES_AT_ONCE);
    for (const [key, cool] of this.cooling) {
      if (cool.preparing && !cool.preparing.waits && cool.until > now && keys.has(key) && now - cool.preparing.since < PREPARING_SLOT_MS) copyRoom -= 1;
    }
    for (const [key, { file, quality }] of keys) {
      const held = this.held.get(key);
      if (held?.quality === quality) continue;
      const cool = this.cooling.get(key);
      if (cool && cool.until > now) {
        soonest = Math.min(soonest ?? Infinity, cool.until - now);
        if (!held && !cool.preparing) resting += 1;
        continue;
      }
      const source = this.options.sourceOf(file, quality);
      if (!source || (source.kind === "copy" && this.outdatedUntil > now)) {
        if (!held) unavailable += 1;
        // Nothing else says when the PC has been updated.
        if (source) soonest = Math.min(soonest ?? Infinity, this.outdatedUntil - now);
        continue;
      }
      if (todo.length >= room) continue;
      if (source.kind === "copy" && copyRoom-- <= 0) continue;
      todo.push({ key, file, quality, source });
    }
    this.unavailable = unavailable;
    this.resting = resting;
    this.emit();
    if (todo.length === 0) return soonest;

    let next = 0;
    const failures: unknown[] = [];
    const most = todo.some(({ source }) => source.kind === "content") ? DRIVE_AT_ONCE : AT_ONCE_MAX;
    const worker = async (place: number) => {
      // Fewer at once takes effect now, not after the hundreds this round may hold.
      while (!signal.aborted && failures.length === 0 && next < todo.length && place < this.workers) {
        const item = todo[next++]!;
        await this.save(item, signal).catch((error: unknown) => failures.push(error));
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.workers, most, todo.length) }, (_, place) => worker(place)));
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
    const now = this.now();
    if (probe?.state) {
      this.plainMisses.clear();
      this.outdatedUntil = 0;
    }
    if (probe?.state === "ready" && probe.bytes > 0) return probe.bytes;
    if (probe?.state === "preparing") {
      // Asked less and less often while the PC is still at it.
      const before = this.cooling.get(key)?.preparing ? this.cooling.get(key)! : null;
      const tries = before ? before.tries + 1 : 0;
      const since = before?.preparing?.since ?? now;
      const asked = Math.min(probe.retryAfterMs ?? 0, RETRY_AFTER_MAX_MS);
      const wait = Math.max(Math.min(PREPARING_MS * 2 ** tries, PREPARING_MAX_MS), asked);
      this.cooling.set(key, { tries, until: now + wait, preparing: { since, waits: asked > PREPARING_LONG_MS } });
    } else if (probe?.state === "refused") this.refused.set(named(key, quality), now + REFUSED_MS);
    // Only the copy route missing altogether means an old PC. A moved file, an error or a refused session is one file's trouble.
    else if (probe?.state === null && probe.status === 404 && this.plainMisses.add(key).size >= OLD_PC_MISSES) {
      this.outdatedUntil = now + OUTDATED_MS;
      // The ones before were the same old PC: they wait for it to be updated too, not as files that failed.
      for (const missed of this.plainMisses) if (!this.cooling.get(missed)?.preparing) this.cooling.delete(missed);
    } else this.cool(key);
    this.emit();
    return null;
  }

  private async save(item: Todo, signal: AbortSignal): Promise<void> {
    const { key, file, quality, source } = item;
    const { store } = this.options;
    // The list can change while a round goes on, which may hold hundreds of files, and while the PC is asked about one.
    if (!this.wantedKeys.has(key)) return;
    const expected = source.kind === "copy" ? await this.sizeOfCopy(item, source.uri, signal) : file.size;
    if (expected === null || !this.wantedKeys.has(key)) return;
    const id = named(key, quality);
    const part = `${source.kind === "copy" ? named(`${key}.${expected}`, quality) : id}${PART_SUFFIX}`;
    const half = this.halves.get(id);
    if (half && half !== part) store.remove(half);
    this.halves.set(id, part);
    const needs = Math.max(0, expected - store.size(part));
    if (store.freeBytes() < needs + this.reserved + SPARE_BYTES) {
      // The room may only be spoken for by the others on their way, so this one is looked at again after them.
      if (this.reserved > 0) return;
      throw new StorageFull();
    }
    this.reserved += needs;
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
              // It can't be stopped either: unpairing doesn't wait for a large video, and what arrives late is dropped.
              return untilAborted(store.copyFrom(source.uri, part), signal);
            })();
    } catch (error) {
      if (signal.aborted) return;
      console.warn(`Couldn't keep ${file.filename} on this phone.`, error);
    } finally {
      this.reserved -= needs;
      this.fetching.delete(part);
    }
    if (signal.aborted) return;
    if (size !== expected) {
      // A shorter download is the start of the file and stays for next time; anything else is not worth keeping.
      if (size > expected || source.kind === "content") store.remove(part);
      this.cool(key);
      return;
    }
    const name = named(`${key}.${size}`, quality);
    const before = this.held.get(key);
    store.rename(part, name);
    this.halves.delete(id);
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
    // Opened files waiting after they left the list count with the opened files too.
    let openedHeld = 0;
    let openedBytes = 0;
    for (const [key, held] of this.held) {
      if (this.reasons.get(key) !== "opened") continue;
      openedHeld += 1;
      openedBytes += held.bytes;
    }
    const current = this.fetching.values().next().value;
    return {
      held: this.held.size,
      bytes,
      openedHeld,
      openedBytes,
      wanted: this.wanted.length,
      missing,
      unavailable: this.unavailable,
      resting: this.resting,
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
