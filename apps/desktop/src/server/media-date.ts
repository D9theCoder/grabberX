import "server-only";
import { open, readFile, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";

/** The date a camera or phone saved inside a photo or video, as Unix time in milliseconds. Null when there is none. */
export async function dateInside(path: string): Promise<number | null> {
  try {
    return mediaKindOf(path) === "image" ? await photoDate(path) : /\.(mp4|mov|m4v)$/i.test(path) ? await videoDate(path) : null;
  } catch {
    return null;
  }
}

const PHOTO_MAX_BYTES = 128 * 1024 * 1024;

async function photoDate(path: string): Promise<number | null> {
  if ((await stat(path)).size > PHOTO_MAX_BYTES) return null;
  // From memory: sharp keeps a file it opened by its path open, and Windows then refuses to move it.
  const { default: sharp } = await import("sharp");
  const { exif } = await sharp(await readFile(path)).metadata();
  return exif ? exifDate(exif) : null;
}

const EXIF_IFD = 0x8769;
const TAKEN = 0x9003;
const DIGITIZED = 0x9004;
const CHANGED = 0x0132;

/** Exif is a TIFF file in small: a table of tags, one of which points to the table with the date a photo was taken. */
export function exifDate(exif: Buffer): number | null {
  const tiff = exif.subarray(0, 4).toString("latin1") === "Exif" ? exif.subarray(6) : exif;
  if (tiff.length < 8) return null;
  const little = tiff.toString("latin1", 0, 2) === "II";
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const table = (at: number): Map<number, number> => {
    const tags = new Map<number, number>();
    if (at + 2 > tiff.length) return tags;
    for (let index = 0; index < u16(at); index += 1) {
      const entry = at + 2 + index * 12;
      if (entry + 12 > tiff.length) break;
      tags.set(u16(entry), u32(entry + 8));
    }
    return tags;
  };
  const main = table(u32(4));
  const detail = main.has(EXIF_IFD) ? table(main.get(EXIF_IFD)!) : new Map<number, number>();
  for (const at of [detail.get(TAKEN), detail.get(DIGITIZED), main.get(CHANGED)]) {
    const parts = at === undefined ? null : /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(tiff.toString("latin1", at, at + 19));
    if (!parts) continue;
    const [year, month, day, hour, minute, second] = parts.slice(1).map(Number) as [number, number, number, number, number, number];
    // The camera's own clock, which is the user's in most cases: Exif seldom says the time zone.
    const time = month >= 1 && day >= 1 ? new Date(year, month - 1, day, hour, minute, second).getTime() : NaN;
    if (Number.isFinite(time)) return time;
  }
  return null;
}

/** QuickTime counts seconds from 1904. */
const QUICKTIME_START = Date.UTC(1904, 0, 1);

async function videoDate(path: string): Promise<number | null> {
  const file = await open(path, "r");
  try {
    const moov = await findBox(file, "moov", 0, (await file.stat()).size);
    const mvhd = moov && (await findBox(file, "mvhd", moov.from, moov.to));
    if (!mvhd) return null;
    const head = Buffer.alloc(12);
    if ((await file.read(head, 0, 12, mvhd.from)).bytesRead < 12) return null;
    const seconds = head[0] === 1 ? Number(head.readBigUInt64BE(4)) : head.readUInt32BE(4);
    return seconds > 0 ? QUICKTIME_START + seconds * 1000 : null;
  } finally {
    await file.close();
  }
}

/** Where the content of the first box of `type` between two places is. */
async function findBox(file: FileHandle, type: string, start: number, end: number): Promise<{ from: number; to: number } | null> {
  const head = Buffer.alloc(16);
  for (let at = start; at + 8 <= end; ) {
    if ((await file.read(head, 0, 16, at)).bytesRead < 8) return null;
    const short = head.readUInt32BE(0);
    const size = short === 0 ? end - at : short === 1 ? Number(head.readBigUInt64BE(8)) : short;
    const header = short === 1 ? 16 : 8;
    if (size < header) return null;
    if (head.toString("latin1", 4, 8) === type) return { from: at + header, to: Math.min(at + size, end) };
    at += size;
  }
  return null;
}
