/**
 * The PC's smoothed videos cached on this phone: which there are, how far one being cached is, and what changes them.
 * Those cached on purpose stay until the person removes them; those kept because they were played (`played`) have a
 * limit and a Clear of their own, and caching one on purpose makes it one of the first kind.
 */
import { File, Paths } from "expo-file-system";
import { useEffect, useSyncExternalStore } from "react";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { isUnmetered } from "../../modules/system";
import {
  cacheCopy,
  cachedCopyKeys,
  cancelCacheCopy,
  copyStatus,
  dropCopy,
  emptyPlayedCopies,
  keepPlayedCopy,
  keepsPlayedCopies,
  playedCopyKeys,
  stopKeepingPlayed,
} from "../../modules/smooth-motion";
import { smoothFileSource } from "../core/api";
import type { Session } from "../core/api";
import { losersTo, NOT_CACHED, parseCopies, parseRemoved, pcKeepWanted, sideOf, stillHeld, withCopy, withPlayed, withRemoved } from "../core/smooth-copies";
import type { CachedCopy, CopyState } from "../core/smooth-copies";
import { currentSmooth, useSmooth } from "./smooth";
import { asWork } from "./work";

const file = () => new File(Paths.document, "smooth-copies.json");
const removedFile = () => new File(Paths.document, "smooth-removed.json");

/**
 * The videos whose cached copy was removed by hand. Playing one again doesn't keep it again by itself: the person said
 * they don't want it here, until they cache it on purpose again.
 */
let removed: string[] | null = null;

function readRemoved(): string[] {
  if (removed) return removed;
  try {
    const at = removedFile();
    removed = parseRemoved(at.exists ? at.textSync() : null);
  } catch (error) {
    console.warn("Couldn't read which cached videos were removed.", error);
    removed = [];
  }
  return removed;
}

/** Whether the person removed `id`'s cached copy by hand, so it isn't kept again by itself. */
export const removedByHand = (id: string): boolean => readRemoved().includes(id);

function noteRemoved(id: string, on: boolean) {
  const known = readRemoved();
  if (known.includes(id) === on) return;
  removed = withRemoved(known, id, on);
  try {
    const at = removedFile();
    if (removed.length === 0) {
      if (at.exists) at.delete();
      return;
    }
    if (!at.exists) at.create();
    at.write(JSON.stringify(removed));
  } catch (error) {
    console.warn("Couldn't note which cached videos were removed.", error);
  }
}

interface Copies {
  cached: readonly CachedCopy[];
  /** How much of each video being cached is here, 0 to 1, by its id. */
  caching: ReadonlyMap<string, number>;
}

let copies: Copies | null = null;
let fileKeys: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

const keyFor = (account: string, path: string, version: string) => `${account.toLowerCase()}|${path}|${version}`;

function set(change: Partial<Copies>) {
  copies = { ...read(), ...change };
  if ("cached" in change) fileKeys = null;
  for (const listener of listeners) listener();
}

function write(cached: readonly CachedCopy[]) {
  set({ cached });
  try {
    const at = file();
    if (!at.exists) at.create();
    at.write(JSON.stringify(cached));
  } catch (error) {
    console.warn("Couldn't note the cached videos.", error);
  }
}

function read(): Copies {
  if (copies) return copies;
  let text: string | null = null;
  try {
    const at = file();
    text = at.exists ? at.textSync() : null;
  } catch (error) {
    console.warn("Couldn't read the cached videos.", error);
  }
  copies = { cached: parseCopies(text), caching: new Map() };
  if (copies.cached.length > 0) void checkCopies();
  return copies;
}

/** Forgets those the phone no longer has, after the cache was cleared or Android took space back. */
export async function checkCopies(): Promise<void> {
  try {
    const [keys, played] = await Promise.all([cachedCopyKeys(), playedCopyKeys()]);
    const { cached } = read();
    const held = stillHeld(cached, keys, played);
    if (held.length !== cached.length || held.some((copy, index) => copy !== cached[index])) write(held);
  } catch (error) {
    console.warn("Couldn't check the cached videos.", error);
  }
}

export function subscribeCachedCopies(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** O(1) check for tile badges: whether a smoothed copy of this video is cached on this phone. */
export function hasCachedCopyFor(file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">): boolean {
  if (!fileKeys) {
    fileKeys = new Set(read().cached.map((copy) => keyFor(copy.account, copy.path, copy.version)));
  }
  return fileKeys.size > 0 && fileKeys.has(keyFor(file.account, offlineRelPath(file.folder, file.filename), file.v));
}

/** The cached videos as written down now, outside a component. */
export const cachedCopiesNow = (): readonly CachedCopy[] => read().cached;

export const useCachedCopies = (): readonly CachedCopy[] => useSyncExternalStore(subscribeCachedCopies, () => read().cached);

const state = new Map<number, CopyState>();
const CACHED: CopyState = { kind: "cached" };
const PLAYED: CopyState = { kind: "played" };

/** The same object for the same percentage, so progress redraws a row at most a hundred times. */
function cachingState(share: number): CopyState {
  const percent = Math.floor(share * 100);
  const known = state.get(percent) ?? { kind: "caching", share: percent / 100 };
  state.set(percent, known);
  return known;
}

export function copyStateOf(id: string): CopyState {
  const { cached, caching } = read();
  const share = caching.get(id);
  if (share !== undefined) return cachingState(share);
  const copy = cached.find((entry) => entry.id === id);
  return copy ? (copy.played ? PLAYED : CACHED) : NOT_CACHED;
}

export const useCopyState = (id: string | null): CopyState => useSyncExternalStore(subscribeCachedCopies, () => (id === null ? NOT_CACHED : copyStateOf(id)));

function setShare(id: string, share: number | null) {
  const caching = new Map(read().caching);
  if (share === null) caching.delete(id);
  else caching.set(id, share);
  set({ caching });
}

/** Caches a smoothed video whole. True once it is here, false when it was cancelled; rejects with why it can't be. */
export async function cacheSmoothed(session: Session, copy: CachedCopy): Promise<boolean> {
  if (read().caching.has(copy.id)) return false;
  setShare(copy.id, 0);
  try {
    const { uri, headers } = smoothFileSource(session, copy.id);
    const line = () => `Smoothed video ${Math.floor((read().caching.get(copy.id) ?? 0) * 100)}%`;
    const done = await asWork(line, () =>
      cacheCopy(uri, headers, copy.id, (here, size) => {
        const share = size > 0 ? here / size : 0;
        // Several pieces arrive at once, so their reports can come out of order.
        if (share > (read().caching.get(copy.id) ?? 1)) setShare(copy.id, share);
      }),
    );
    if (done) {
      // What is written down already names what made it best: a copy this phone made, say, cached on purpose now.
      const known = read().cached.find(({ id }) => id === copy.id);
      const bytes = copy.bytes ?? known?.bytes ?? (await copyStatus(copy.id))?.size ?? null;
      const entry: CachedCopy = { ...copy, madeWith: known?.madeWith ?? copy.madeWith, bytes };
      write(withCopy(read().cached, entry));
      // Cached on purpose again: it may be kept as played again later too.
      noteRemoved(copy.id, false);
      // Kept on purpose beats any copy of the same video kept by itself, the PC's or this phone's.
      await dropLosers(onPurposeEntry(entry));
    }
    return done;
  } finally {
    setShare(copy.id, null);
  }
}

export const cancelSmoothed = (id: string) => cancelCacheCopy(id);

const onPurposeEntry = (copy: CachedCopy): CachedCopy => read().cached.find(({ id }) => id === copy.id) ?? copy;

/**
 * Takes away the copies of `kept`'s video that it beats (`losersTo`), so a video has one smoothed copy. Not by hand:
 * any of them may be kept again later, when the rules allow.
 */
async function dropLosers(kept: CachedCopy): Promise<void> {
  const losers = losersTo(read().cached, kept, currentSmooth().copyWinner);
  if (losers.length === 0) return;
  for (const id of losers) {
    toKeep.delete(id);
    await dropCopy(id).catch((error) => console.warn("Couldn't remove a smoothed copy another one replaced.", error));
  }
  const gone = new Set(losers);
  write(read().cached.filter(({ id }) => !gone.has(id)));
}

/**
 * Writes down a copy kept by itself because it was played, the PC's or one this phone made, unless one of the same
 * name is written down already, and takes away the copies of the same video it beats.
 */
export async function notePlayedCopy(copy: CachedCopy): Promise<void> {
  // Read after the wait for it, so a change meanwhile isn't written over.
  const known = read().cached;
  const added = withPlayed(known, copy);
  if (added !== known) write(added);
  await dropLosers(read().cached.find(({ id }) => id === copy.id) ?? { ...copy, played: true });
}

export async function dropSmoothed(id: string): Promise<void> {
  noteRemoved(id, true);
  toKeep.delete(id);
  await dropCopy(id);
  write(read().cached.filter((copy) => copy.id !== id));
}

/** Videos waiting to be kept because they were played, one at a time so each comes in as fast as it can. */
const toKeep = new Map<string, { session: Session; copy: CachedCopy }>();
let keeping: string | null = null;

/**
 * Keeps one of the PC's smoothed videos on this phone because it was played, under the played ones' own limit (Settings
 * → Storage), when this build can. One cached on purpose is left as it is, and so is one being cached on purpose now.
 * Quiet: a video that couldn't be kept is fetched as it plays, as before, and tried again the next time it is played.
 */
export function keepPlayedSmoothed(session: Session, copy: CachedCopy): void {
  if (!keepsPlayedCopies || !currentSmooth().keepPlayed || read().caching.has(copy.id) || readRemoved().includes(copy.id)) return;
  // One this phone made is here whole already, and the PC has nothing to fetch for it.
  if (sideOf(copy.id) === "phone") return;
  const known = read().cached.find(({ id }) => id === copy.id);
  if (known && !known.played) return;
  // Another copy of the video cached on purpose, or this phone's own with "Prefer phone", stays the one copy.
  if (!pcKeepWanted(read().cached, copy, copy.id, currentSmooth().copyWinner)) return;
  if (keeping === copy.id || toKeep.has(copy.id)) return;
  toKeep.set(copy.id, { session, copy });
  void keepNext();
}

async function keepNext(): Promise<void> {
  if (keeping !== null) return;
  const next = toKeep.entries().next();
  if (next.done) return;
  const [id, { session, copy }] = next.value;
  toKeep.delete(id);
  const { keepPlayed, keepPlayedOn } = currentSmooth();
  // Turned off since, or Wi-Fi only now and on mobile data: tried again the next time it plays.
  const wifiOnly = keepPlayedOn === "wifi";
  if (!keepPlayed || (wifiOnly && isUnmetered() === false)) return void keepNext();
  keeping = id;
  try {
    const { uri, headers } = smoothFileSource(session, id);
    const kept = await asWork(() => "A smoothed video", () => keepPlayedCopy(uri, headers, id, wifiOnly));
    // Cached on purpose meanwhile: that one is written down already.
    if (kept && !read().caching.has(id)) {
      const { account, path, version, madeWith } = copy;
      const bytes = copy.bytes ?? (await copyStatus(id))?.size ?? null;
      // When it was kept, which "Newest" goes by.
      await notePlayedCopy({ id, account, path, version, madeWith, bytes, addedAt: Date.now() });
    }
  } catch (error) {
    console.warn("Couldn't keep the played smooth video.", error);
  } finally {
    keeping = null;
  }
  // Keeping one can have let the one played longest ago go.
  await checkCopies();
  void keepNext();
}

/** How long a smoothed video plays before it is kept, so one only swiped past isn't fetched whole. */
const KEEP_AFTER_MS = 3000;

/**
 * Keeps `copy`, one of the PC's smoothed videos, once it has been on screen a moment, when Settings → Motion says to
 * cache played videos. Null while nothing of the PC's plays.
 */
export function useKeepPlayed(session: Session | null, copy: CachedCopy | null): void {
  const { keepPlayed } = useSmooth();
  const id = keepPlayed && session ? (copy?.id ?? null) : null;
  useEffect(() => {
    if (id === null || !session || !copy) return;
    const timer = setTimeout(() => keepPlayedSmoothed(session, copy), KEEP_AFTER_MS);
    return () => clearTimeout(timer);
    // The copy's other fields are only what is written down of it.
  }, [id, session]);
}

/**
 * Stops keeping played videos, the one being fetched and those waiting, for when Settings → Motion turns it off or
 * limits it to Wi-Fi while on mobile data. What came of the one being fetched goes back among the other smooth videos.
 */
export function stopKeepingPlayedSmoothed(): void {
  toKeep.clear();
  stopKeepingPlayed();
}

/** For the played ones' own Clear: those cached on purpose stay. */
export async function clearPlayedSmoothed(): Promise<void> {
  toKeep.clear();
  await emptyPlayedCopies();
  write(read().cached.filter((copy) => !copy.played));
}

/** For unpairing, along with the videos themselves. */
export function forgetSmoothed(): void {
  toKeep.clear();
  removed = null;
  try {
    const at = removedFile();
    if (at.exists) at.delete();
  } catch (error) {
    console.warn("Couldn't forget which cached videos were removed.", error);
  }
  write([]);
}
