/**
 * Grouping files that are the same picture or the same file. Pure: the fingerprints come from the server.
 *
 * - Exact copies have the same size and the same SHA-1.
 * - Photos that look the same have difference hashes (dHash, 64 bits) at most `SIMILAR_BITS` apart, which catches the
 *   same photo saved again at another size or quality.
 */

export const SIMILAR_BITS = 4;

export interface Fingerprinted {
  /** `account/path`, the file's id in the gallery. */
  id: string;
  account: string;
  path: string;
  kind: "image" | "video";
  size: number;
  /** When the file appeared on this PC. */
  addedAt: number;
  width?: number;
  height?: number;
  /** Hex SHA-1, for files that share their size with another. */
  sha1?: string;
  /** 16 hex digits, photos only. */
  dhash?: string;
}

export interface DuplicateGroup {
  /** "exact": byte for byte the same. "similar": the same picture, in another size or quality. */
  match: "exact" | "similar";
  /** Best first: the one to keep. */
  files: Fingerprinted[];
  /** What deleting all but the first frees. */
  spare: number;
}

/** Where the duplicate finder is: never run, running, or what it found. */
export type DuplicateScan =
  | { state: "idle" }
  | { state: "running"; done: number; total: number; startedAt: number }
  | { state: "done"; groups: DuplicateGroup[]; files: number; finishedAt: number }
  | { state: "failed"; error: string };

/** The number of bits two 16-digit hex hashes differ in. */
export function hammingHex(a: string, b: string): number {
  let bits = 0;
  for (let index = 0; index < a.length; index += 8) {
    let x = (Number.parseInt(a.slice(index, index + 8), 16) ^ Number.parseInt(b.slice(index, index + 8), 16)) >>> 0;
    while (x) {
      x &= x - 1;
      bits++;
    }
  }
  return bits;
}

/**
 * Whether a hash says enough about its picture to compare. A plain colour, a blank frame or a smooth gradient hashes
 * to (nearly) all zeros or all ones whatever it shows, so such photos only match as exact copies.
 */
export function informative(dhash: string): boolean {
  if (dhash.length !== 16) return false;
  const bits = hammingHex(dhash, "0000000000000000");
  return bits >= 4 && bits <= 60;
}

/** The difference hash of a 9×8 greyscale picture, row by row: a bit for each pixel brighter than its right neighbour. */
export function dhashOf(pixels: Uint8Array | readonly number[]): string {
  if (pixels.length < 72) throw new Error("A dHash needs 9×8 pixels.");
  let hex = "";
  for (let row = 0; row < 8; row++) {
    let byte = 0;
    for (let column = 0; column < 8; column++) {
      const at = row * 9 + column;
      byte = (byte << 1) | (pixels[at]! > pixels[at + 1]! ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** Sizes that more than one file has: only those need a SHA-1. */
export function sharedSizes(files: readonly Pick<Fingerprinted, "size">[]): Set<number> {
  const seen = new Set<number>();
  const shared = new Set<number>();
  for (const { size } of files) {
    if (size === 0) continue;
    if (seen.has(size)) shared.add(size);
    seen.add(size);
  }
  return shared;
}

/** Best first: most pixels, then largest file, then the one that came first (the original over a later copy). */
function better(a: Fingerprinted, b: Fingerprinted): number {
  const pixels = (file: Fingerprinted) => (file.width ?? 0) * (file.height ?? 0);
  return pixels(b) - pixels(a) || b.size - a.size || a.addedAt - b.addedAt || a.id.localeCompare(b.id);
}

class Sets {
  private readonly parent: number[];
  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, index) => index);
  }
  find(index: number): number {
    while (this.parent[index] !== index) {
      this.parent[index] = this.parent[this.parent[index]!]!;
      index = this.parent[index]!;
    }
    return index;
  }
  join(a: number, b: number): void {
    this.parent[this.find(a)] = this.find(b);
  }
}

// Five bands of the 64 bits: two hashes at most four bits apart agree on at least one band (pigeonhole), so only
// files sharing a band are compared, never every pair of a large library.
/** Past this many photos sharing a band, only identical hashes are grouped. */
const CROWDED = 300;

const BANDS: [number, number][] = [
  [0, 3],
  [3, 6],
  [6, 9],
  [9, 12],
  [12, 16],
];

/**
 * The groups of copies and lookalikes, the most space to free first. A file is in one group at most: an exact copy
 * that also looks like other photos joins their "similar" group.
 */
export function findDuplicates(files: readonly Fingerprinted[], similarBits = SIMILAR_BITS): DuplicateGroup[] {
  const sets = new Sets(files.length);

  const bySha = new Map<string, number>();
  files.forEach((file, index) => {
    if (!file.sha1) return;
    const key = `${file.size}:${file.sha1}`;
    const other = bySha.get(key);
    if (other === undefined) bySha.set(key, index);
    else sets.join(index, other);
  });

  if (similarBits >= 0) {
    for (const [from, to] of BANDS) {
      const buckets = new Map<string, number[]>();
      files.forEach((file, index) => {
        if (file.kind !== "image" || !file.dhash || !informative(file.dhash)) return;
        const band = file.dhash.slice(from, to);
        const bucket = buckets.get(band);
        if (bucket) bucket.push(index);
        else buckets.set(band, [index]);
      });
      for (const bucket of buckets.values()) {
        if (bucket.length > CROWDED) {
          // A band shared by very many photos is a plain colour or a blank frame. Comparing every pair would be
          // slow and says little, so there only identical hashes go together.
          const same = new Map<string, number>();
          for (const index of bucket) {
            const other = same.get(files[index]!.dhash!);
            if (other === undefined) same.set(files[index]!.dhash!, index);
            else sets.join(index, other);
          }
          continue;
        }
        for (let i = 0; i < bucket.length; i++) {
          for (let j = i + 1; j < bucket.length; j++) {
            const a = bucket[i]!;
            const b = bucket[j]!;
            if (sets.find(a) !== sets.find(b) && hammingHex(files[a]!.dhash!, files[b]!.dhash!) <= similarBits) sets.join(a, b);
          }
        }
      }
    }
  }

  const groups = new Map<number, number[]>();
  files.forEach((_, index) => {
    const root = sets.find(index);
    const group = groups.get(root);
    if (group) group.push(index);
    else groups.set(root, [index]);
  });

  const result: DuplicateGroup[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    for (const sorted of alike(members.map((index) => files[index]!).sort(better), similarBits)) result.push(groupOf(sorted));
  }
  return result.sort((a, b) => b.spare - a.spare || a.files[0]!.id.localeCompare(b.files[0]!.id));
}

/**
 * Splits a chain of lookalikes into groups whose files all look like each other. Without it A and C are called the
 * same picture because both look like B, and the user may keep any one of a group. The best file leads each.
 */
function alike(sorted: Fingerprinted[], similarBits: number): Fingerprinted[][] {
  const groups: { files: Fingerprinted[]; shas: Set<string>; hashes: Set<string> }[] = [];
  for (const file of sorted) {
    const fits = groups.find(
      ({ shas, hashes }) =>
        (file.sha1 !== undefined && shas.has(`${file.size}:${file.sha1}`)) ||
        (file.dhash !== undefined && informative(file.dhash) && hashes.size > 0 && [...hashes].every((hash) => hammingHex(hash, file.dhash!) <= similarBits)),
    );
    const group = fits ?? { files: [], shas: new Set(), hashes: new Set() };
    if (!fits) groups.push(group);
    group.files.push(file);
    if (file.sha1 !== undefined) group.shas.add(`${file.size}:${file.sha1}`);
    if (file.dhash !== undefined && informative(file.dhash)) group.hashes.add(file.dhash);
  }
  return groups.map((group) => group.files).filter((files) => files.length > 1);
}

function groupOf(sorted: Fingerprinted[]): DuplicateGroup {
  // Exact only when every member has the same bytes.
  const sha = sorted[0]!.sha1;
  const exact = sha !== undefined && sorted.every((file) => file.sha1 === sha && file.size === sorted[0]!.size);
  return { match: exact ? "exact" : "similar", files: sorted, spare: sorted.slice(1).reduce((sum, file) => sum + file.size, 0) };
}
