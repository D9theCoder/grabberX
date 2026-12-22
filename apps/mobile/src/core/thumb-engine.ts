import { AT_ONCE_MAX } from "@grabberx/shared/lib/at-once";
import { formatCount } from "@grabberx/shared/lib/format";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { ApiError, offlineThumbSource } from "./api";
import type { Session } from "./api";
import { fileKey, PART_SUFFIX } from "./file-key";

/** The phone's disk and network transfers, so the engine itself runs anywhere. */
export interface ThumbStore {
  list(): string[];
  /** Downloads into `name` and resolves once it is whole. */
  transfer(name: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown>;
  rename(name: string, to: string): void;
  remove(name: string): void;
  uri(name: string): string;
  freeBytes(): number;
}

export interface ThumbPc {
  /** Resolves only when the PC itself answered, so nothing else at its address is taken for it. */
  check(session: Session): Promise<unknown>;
  /** What the PC answers for a thumbnail, without downloading it. */
  probe(session: Session, url: string): Promise<{ status: number }>;
}

/** Why saving waits for something outside the app: a charger, or a network that isn't metered. */
export type SaveCondition = "charging" | "unmetered";

/** What the person asked of the thumbnails on this phone. */
export interface ThumbPrefs {
  /** Thumbnails of new files are saved by themselves. Null until the person first saved them all or used the switch. */
  keepUp: boolean | null;
  /** "Save all thumbnails" was tapped and isn't done, so a later start of the app goes on with it. */
  saving: boolean;
}

export const NO_THUMBS: ThumbPrefs = { keepUp: null, saving: false };

/** The first tap also turns on keeping them up to date; one after that was switched off saves them this once. */
export const saveAllThumbs = ({ keepUp }: ThumbPrefs): ThumbPrefs => ({ keepUp: keepUp ?? true, saving: true });

/** Without the switch off too, the saving that was just stopped would go on by itself. */
export const STOPPED_THUMBS: ThumbPrefs = { keepUp: false, saving: false };

type Trouble = "pc" | "outdated" | "storage" | "error";

/** Everything a screen shows about it. A new object is made for every change. */
export interface ThumbSnapshot {
  done: number;
  total: number;
  /** Files the PC has no thumbnail of for now. They are asked for again later. */
  failed: number;
  working: boolean;
  /** Why nothing is saved right now, when something is meant to be. */
  waiting: "battery" | SaveCondition | Trouble | null;
}

export const INITIAL_THUMBS: ThumbSnapshot = { done: 0, total: 0, failed: 0, working: false, waiting: null };

interface ThumbOptions {
  session: Session;
  store: ThumbStore;
  pc: ThumbPc;
  /** Everything "Save all" could save is here. */
  onSavedAll: () => void;
  onRevoked: () => void;
  onUnreachable?: () => void;
  /** Asked before each round: what the person's own conditions are waiting for, if anything. */
  blockedBy?: () => SaveCondition | null;
  now?: () => number;
}

const MINUTE = 60_000;
const LONG_WAIT_MS = 5 * MINUTE;
const BACKOFF_MS = [3000, 6000, 12_000, 24_000, 48_000, MINUTE];
/** Room left for the rest of the phone. */
const SPARE_BYTES = 200 * 1024 * 1024;
/** Asking the disk how full it is, or for the charger, blocks the app, so thumbnails, which are tiny, ask only now and then. */
const CHECK_EVERY = 25;
/** How often a wait for a charger, Wi-Fi or Battery Saver looks again. */
const CONDITION_POLL_MS = 15_000;
/** Thumbnails are tiny, so a few more than the files the phone was told to save at once. */
const LEAST_AT_ONCE = 6;
const EMIT_MS = 300;

class StorageFull extends Error {}
class Revoked extends Error {}
class Outdated extends Error {}

/** Resolves as soon as `signal` aborts: a check can't be cancelled, and may wait long on a PC that is off. */
function unlessAborted(job: Promise<unknown>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const give = () => resolve();
    signal.addEventListener("abort", give, { once: true });
    job.then(give, reject).finally(() => signal.removeEventListener("abort", give));
  });
}

/**
 * Saves the library's thumbnails on the phone while `state/saving.ts` lets it: all of them once the person asks, and those of
 * new files after that for as long as they want it. What is here is read from the disk, so any interruption carries on
 * where it stopped. Thumbnails of files that left the library go.
 */
export class ThumbEngine {
  private snapshotValue = INITIAL_THUMBS;
  private readonly listeners = new Set<() => void>();
  private readonly held = new Set<string>();
  private files: readonly OfflineIndexFile[] = [];
  /** `files` by key, made once per list: hashing thousands of names again for each question holds up the app. */
  private keys = new Map<string, OfflineIndexFile>();
  /** How many of `files` have their thumbnail here. */
  private done = 0;
  /** Thumbnails left alone until then, by key. */
  private readonly skip = new Map<string, number>();
  private wants: ThumbPrefs = NO_THUMBS;
  private stopped = true;
  private foreground = true;
  private batterySaving = false;
  private atOnce = LEAST_AT_ONCE;
  private abort = new AbortController();
  private running: Promise<void> = Promise.resolve();
  private sleeper: (() => void) | null = null;
  /** Something changed while the loop was busy, so its next sleep is skipped. */
  private woken = false;
  private working = false;
  private condition: ThumbSnapshot["waiting"] = null;
  private trouble: Trouble | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: ThumbOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The only time the folder is listed, which blocks the app for thousands of files unless `names` were listed off its thread. */
  load(names?: readonly string[]): void {
    const { store } = this.options;
    this.held.clear();
    for (const name of names ?? store.list()) {
      if (name.endsWith(PART_SUFFIX)) store.remove(name);
      else this.held.add(name);
    }
    this.count();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.abort = new AbortController();
    this.running = this.loop();
  }

  async stop(): Promise<void> {
    this.halt();
    await this.running;
  }

  private halt(): void {
    this.stopped = true;
    this.abort.abort();
    this.wake();
  }

  setWants(wants: ThumbPrefs): void {
    if (wants.keepUp === this.wants.keepUp && wants.saving === this.wants.saving) return;
    // Asked for by hand, so what was left alone is asked for again too.
    if (wants.saving && !this.wants.saving) this.skip.clear();
    this.wants = wants;
    this.interrupt();
  }

  /** The app is on the screen, or Android lets it go on behind it. Otherwise transfers stop cleanly and go on later. */
  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    this.interrupt();
  }

  /** How many are saved at once, never fewer than a few. */
  setWorkers(count: number): void {
    this.atOnce = Math.max(LEAST_AT_ONCE, Math.min(AT_ONCE_MAX, Math.round(count)));
  }

  /** Android's Battery Saver is on and saving is to wait for it. */
  setBatterySaving(saving: boolean): void {
    if (this.batterySaving === saving) return;
    this.batterySaving = saving;
    this.interrupt();
  }

  setFiles(files: readonly OfflineIndexFile[]): void {
    if (files === this.files) return;
    this.files = files;
    this.keys = new Map(files.map((file) => [fileKey(file), file]));
    // An empty list says nothing of what is gone: the library may only be unplugged.
    if (files.length > 0) {
      for (const key of this.held) if (!this.keys.has(key)) this.drop(key);
    }
    this.count();
    this.wake();
  }

  /** The PC is there again, or a condition changed: look now. */
  nudge(): void {
    this.trouble = null;
    this.wake();
  }

  thumbUri(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
    const key = fileKey(file);
    return this.held.has(key) ? this.options.store.uri(key) : null;
  }

  /** Drops the thumbnails of files that were just deleted. */
  forget(files: readonly Pick<OfflineIndexFile, "id" | "v">[]): void {
    for (const file of files) if (this.held.has(fileKey(file))) this.drop(fileKey(file));
    this.count();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): ThumbSnapshot => this.snapshotValue;

  private drop(key: string): void {
    this.options.store.remove(key);
    this.held.delete(key);
  }

  private count(): void {
    this.done = 0;
    for (const key of this.keys.keys()) if (this.held.has(key)) this.done += 1;
    this.emit();
  }

  /** Whether anything is meant to be saved now. */
  private get wanted(): boolean {
    return this.foreground && (this.wants.saving || this.wants.keepUp === true);
  }

  /** What saving by itself waits for. Someone who tapped "Save all" is not made to wait for it. */
  private blocked(): ThumbSnapshot["waiting"] {
    if (this.wants.saving) return null;
    return this.batterySaving ? "battery" : (this.options.blockedBy?.() ?? null);
  }

  private interrupt(): void {
    if (!this.wanted || this.blocked()) {
      this.abort.abort();
      this.abort = new AbortController();
    }
    this.wake();
    this.emit();
  }

  private wake(): void {
    this.woken = true;
    this.sleeper?.();
  }

  private async sleep(ms: number | null): Promise<void> {
    if (!this.woken && !this.stopped) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((resolve) => {
        this.sleeper = resolve;
        if (ms !== null) timer = setTimeout(resolve, ms);
      });
      clearTimeout(timer);
      this.sleeper = null;
    }
    this.woken = false;
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      this.condition = this.wanted ? this.blocked() : null;
      this.emit();
      if (!this.wanted || this.condition) {
        // Nothing tells the app when a charger or Wi-Fi comes, so it looks again now and then.
        await this.sleep(this.condition ? CONDITION_POLL_MS : null);
        continue;
      }
      const { signal } = this.abort;
      try {
        const wait = await this.round(signal);
        failures = 0;
        if (wait !== 0) await this.sleep(wait);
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
        this.trouble = error instanceof StorageFull ? "storage" : error instanceof Outdated ? "outdated" : kind === "unreachable" ? "pc" : "error";
        this.emit();
        if (this.trouble === "pc") this.options.onUnreachable?.();
        const settled = this.trouble === "storage" || this.trouble === "outdated";
        await this.sleep(settled ? LONG_WAIT_MS : BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]!);
      }
    }
  }

  /** Saves what is missing, and says how long to wait after it: 0 to look again at once, null for until something changes. */
  private async round(signal: AbortSignal): Promise<number | null> {
    const { files, keys } = this;
    if (files.length === 0) return null;
    const missing = [...keys].filter(([key]) => !this.held.has(key) && (this.skip.get(key) ?? 0) <= this.now());
    if (missing.length === 0) {
      this.trouble = null;
      if (this.wants.saving) {
        this.wants = { ...this.wants, saving: false };
        this.options.onSavedAll();
      }
      this.emit();
      const due = [...this.skip.values()].filter((at) => at > this.now());
      return due.length > 0 ? Math.max(1, Math.min(...due) - this.now()) : null;
    }
    await unlessAborted(this.options.pc.check(this.options.session), signal);
    if (signal.aborted) return 0;
    this.trouble = null;
    this.working = true;
    this.emit();
    let next = 0;
    const problems: unknown[] = [];
    // A new file list starts the round again, so thumbnails of new files come first.
    let held = false;
    const going = () => !signal.aborted && !held && this.files === files && problems.length === 0 && next < missing.length;
    const worker = async (place: number) => {
      while (going() && place < this.atOnce) {
        const at = next++;
        const [key, file] = missing[at]!;
        try {
          if (at % CHECK_EVERY === 0) {
            if (this.options.store.freeBytes() < SPARE_BYTES) throw new StorageFull();
            // Unplugged, or off Wi-Fi, partway through.
            held = this.blocked() !== null;
          }
          if (!held) await this.save(key, file, signal);
        } catch (error) {
          problems.push(error);
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.atOnce, missing.length) }, (_, place) => worker(place)));
    } finally {
      this.working = false;
      this.emit();
    }
    if (problems.length > 0) throw problems[0];
    return 0;
  }

  private async save(key: string, file: OfflineIndexFile, signal: AbortSignal): Promise<void> {
    const { store, session, pc } = this.options;
    const part = `${key}${PART_SUFFIX}`;
    const source = offlineThumbSource(session, file);
    try {
      // Too small to be worth resuming.
      store.remove(part);
      await store.transfer(part, source.uri, source.headers, signal);
    } catch {
      store.remove(part);
      if (signal.aborted) return;
      const { status } = await pc.probe(session, source.uri);
      if (status === 401) throw new Revoked();
      // Only a PC from before thumbnails had their own place refuses them.
      if (status === 403) throw new Outdated();
      // 404 for a video without a poster, 5xx for one bad file: leave it for a while, not for good.
      this.skip.set(key, this.now() + (status >= 500 ? 5 : 30) * MINUTE);
      this.emit();
      return;
    }
    // Deleted while its thumbnail was on the way: kept, it would stay until the next list.
    if (!this.keys.has(key)) return store.remove(part);
    store.rename(part, key);
    this.held.add(key);
    this.skip.delete(key);
    this.done += 1;
    this.emit();
  }

  private compose(): ThumbSnapshot {
    let failed = 0;
    for (const key of this.skip.keys()) if (this.keys.has(key) && !this.held.has(key)) failed += 1;
    const waiting = this.wanted ? (this.condition ?? this.trouble) : null;
    return { done: this.done, total: this.keys.size, failed, working: this.working, waiting };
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
    const last = this.snapshotValue;
    if ((Object.keys(next) as (keyof ThumbSnapshot)[]).every((field) => next[field] === last[field])) return;
    this.snapshotValue = next;
    for (const listener of this.listeners) listener();
  }
}

/**
 * The thumbnails on this phone for Settings, on two lines whatever there is to say, so nothing under them moves. `behind`
 * is that saving goes on with the app off the screen.
 */
export function thumbsLine({ done, total, failed, working, waiting }: ThumbSnapshot, saving: boolean, size: string, behind: boolean): string {
  const all = total > 0 && done >= total;
  const figures = total === 0 ? size : `${all ? "All" : `${formatCount(done)} of`} ${formatCount(total)}, ${size}`;
  const why: Record<NonNullable<ThumbSnapshot["waiting"]>, string> = {
    battery: "Waiting while Battery Saver is on.",
    charging: "Waiting for a charger.",
    unmetered: "Waiting for Wi-Fi.",
    pc: "Goes on once the PC can be reached.",
    outdated: "Update grabberX on the PC to save them.",
    storage: "This phone is out of storage.",
    error: "That didn't work. Trying again soon.",
  };
  let state = all ? "Nothing left to save." : "The rest load as you scroll.";
  if (!all && waiting) state = why[waiting];
  else if (!all && (working || saving)) state = behind ? "Saving. You can leave grabberX meanwhile." : "Saving while grabberX is open.";
  else if (!all && failed > 0 && done + failed >= total) state = `The PC has none for ${formatCount(failed)} for now.`;
  return `${figures}\n${state}`;
}
