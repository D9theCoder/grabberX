/** The PC's smoothed videos cached on this phone: which there are, how far one being cached is, and what changes them. */
import { File, Paths } from "expo-file-system";
import { useSyncExternalStore } from "react";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { cacheCopy, cachedCopyKeys, cancelCacheCopy, copyStatus, dropCopy } from "../../modules/smooth-motion";
import { smoothFileSource } from "../core/api";
import type { Session } from "../core/api";
import { NOT_CACHED, parseCopies, stillHeld, withCopy } from "../core/smooth-copies";
import type { CachedCopy, CopyState } from "../core/smooth-copies";

const file = () => new File(Paths.document, "smooth-copies.json");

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
    const keys = await cachedCopyKeys();
    const { cached } = read();
    const held = stillHeld(cached, keys);
    if (held.length !== cached.length) write(held);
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

export const useCachedCopies = (): readonly CachedCopy[] => useSyncExternalStore(subscribeCachedCopies, () => read().cached);

const state = new Map<number, CopyState>();
const CACHED: CopyState = { kind: "cached" };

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
  return cached.some((copy) => copy.id === id) ? CACHED : NOT_CACHED;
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
    const done = await cacheCopy(uri, headers, copy.id, (here, size) => {
      const share = size > 0 ? here / size : 0;
      // Several pieces arrive at once, so their reports can come out of order.
      if (share > (read().caching.get(copy.id) ?? 1)) setShare(copy.id, share);
    });
    if (done) write(withCopy(read().cached, { ...copy, bytes: copy.bytes ?? (await copyStatus(copy.id))?.size ?? null }));
    return done;
  } finally {
    setShare(copy.id, null);
  }
}

export const cancelSmoothed = (id: string) => cancelCacheCopy(id);

export async function dropSmoothed(id: string): Promise<void> {
  await dropCopy(id);
  write(read().cached.filter((copy) => copy.id !== id));
}

/** For unpairing, along with the videos themselves. */
export function forgetSmoothed(): void {
  write([]);
}
