/** The engine that keeps whole files on this phone, for what reads it outside React: tiles, the viewer, thumbnails. */
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { KeepEngine } from "../core/keep-engine";

let current: KeepEngine | null = null;

export function setKeepEngine(engine: KeepEngine | null): void {
  current = engine;
}

/** The phone's own whole copy of a file, kept by choice, when it has one. */
export function keptCopyOf(file: Pick<OfflineIndexFile, "id" | "v">): string | null {
  return current?.uriOf(file) ?? null;
}

const NOTHING = () => () => {};

/** For `useSyncExternalStore`: tells when what is kept changes. */
export function subscribeKept(listener: () => void): () => void {
  return current ? current.subscribe(listener) : NOTHING();
}
