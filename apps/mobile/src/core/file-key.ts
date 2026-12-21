import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";

/** 53 bits from two FNV-style lanes: plenty to keep tens of thousands of files apart. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0");
}

// The hash is a loop over every character, in an engine with no compiler, and each look asks about every file
// again. A changed file arrives as a new object, so an answer can be kept with the object it was asked about.
const keys = new WeakMap<object, string>();

/** Names one version of one file on the phone's disk, whatever its path looks like. */
export function fileKey(file: Pick<OfflineIndexFile, "id" | "v">): string {
  let key = keys.get(file);
  if (key === undefined) keys.set(file, (key = hash(`${file.id}|${file.v}`)));
  return key;
}

/** Ends the name of a file that is still downloading. */
export const PART_SUFFIX = ".part";
