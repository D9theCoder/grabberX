import "server-only";
import type { Stats } from "node:fs";

/** What says a file is still the one read before. A file replaced by a rename gets a new id, an edited one a new time. */
export function fileStamp(file: string, info: Stats): string {
  return `${file}|${info.mtimeMs}|${info.size}|${info.ino}`;
}

const SETTLE_MS = 50;

/**
 * Two changes within one tick of the file system's clock leave the same mtime, so something read right after a
 * change must not be cached: the next change could look like no change at all.
 */
export function isSettled(mtimeMs: number, readAtMs: number): boolean {
  return readAtMs - mtimeMs > SETTLE_MS;
}
