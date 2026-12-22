/** The engine that keeps whole files on this phone, for what reads it outside React: tiles, the viewer, thumbnails. */
import { useSyncExternalStore } from "react";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { originalSource } from "../core/api";
import type { MediaSource, Session } from "../core/api";
import type { KeepEngine, KeepSnapshot } from "../core/keep-engine";
import { phoneCopyOf } from "../core/phone-files";

let current: KeepEngine | null = null;
let unfollow: (() => void) | null = null;
/** Goes up each time a file is kept or let go. */
let version = 0;
// Apart from the engine's own, so whoever listened before the phone was paired, or paired again, still hears of it.
const listeners = new Set<() => void>();

function changed() {
  version += 1;
  for (const listener of [...listeners]) listener();
}

export function setKeepEngine(engine: KeepEngine | null): void {
  unfollow?.();
  unfollow = null;
  current = engine;
  if (engine) {
    let last = engine.snapshot();
    unfollow = engine.subscribe(() => {
      const now = engine.snapshot();
      // A cached file that is kept from now on, or the other way round, changes only the figures of the opened ones.
      const same = now.held === last.held && now.bytes === last.bytes && now.openedHeld === last.openedHeld && now.openedBytes === last.openedBytes;
      last = now;
      if (!same) changed();
    });
  }
  changed();
}

/** What this phone keeps of a file by choice, whole or in a smaller quality. */
export function keptCopyOf(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
  return current?.uriOf(file) ?? null;
}

/** How a file is on this phone: for good, or cached because it was opened, so it goes when room for those runs out. */
export type OnPhone = "kept" | "cached";

export function onPhoneAs(file: Pick<OfflineIndexFile, "id" | "v">): OnPhone | null {
  if (phoneCopyOf(file.id)) return "kept";
  if (!current?.has(file)) return null;
  return current.reasonOf(file) === "opened" ? "cached" : "kept";
}

const wholeCopyOf = (file: Pick<OfflineIndexFile, "id" | "v" | "size">) => current?.wholeUriOf(file) ?? null;

/** Whether the file itself is on this phone, downloaded here or kept, so nothing else is needed to show or share it. */
export const isWholeHere = (file: Pick<OfflineIndexFile, "id" | "v" | "size">): boolean => phoneCopyOf(file.id) !== null || wholeCopyOf(file) !== null;

/** The file itself from the nearest place: this phone, then wherever `originalSource` finds it. */
export function wholeSource(session: Session, file: Pick<OfflineIndexFile, "id" | "v" | "size" | "account" | "folder" | "filename">): MediaSource {
  const kept = phoneCopyOf(file.id) ? null : wholeCopyOf(file);
  return kept ? { uri: kept, headers: {}, cacheKey: `kept:${file.id}:${file.v}` } : originalSource(session, file);
}

/** For `useSyncExternalStore`: tells when what is kept changes. */
export function subscribeKept(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const NO_KEEP = () => () => {};
const NOTHING_KEPT: KeepSnapshot = { held: 0, bytes: 0, openedHeld: 0, openedBytes: 0, wanted: 0, missing: 0, unavailable: 0, resting: 0, outdated: false, current: null, waiting: null };

/** How much is kept, and what is still to come. */
export const useKeepSnapshot = (keep: KeepEngine | null): KeepSnapshot => useSyncExternalStore(keep?.subscribe ?? NO_KEEP, () => keep?.snapshot() ?? NOTHING_KEPT);

/** Draws again when a file is kept or let go; the number only tells one such moment from another. */
export const useKept = (): number => useSyncExternalStore(subscribeKept, () => version);
