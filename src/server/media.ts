import "server-only";
import { readdir, realpath, stat, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { FolderListing, MediaFile, MediaFolder } from "@grabberx/shared/lib/media-types";
import { compareNames } from "@grabberx/shared/lib/post-info";
import { isSettled } from "@/server/fs-stamp";
import { isDeviceName, isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { getSettings } from "@/server/store";

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/mp4",
};

export function mimeTypeOf(name: string): string | null {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return MIME[extension] ?? null;
}

export class MediaPathError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404,
  ) {
    super(message);
  }
}

// Rejects path separators, drive colons, wildcards, control chars, percent-encoded tricks, and Windows illegal characters,
// while allowing Unicode filenames (CJK, accented letters) and safe punctuation gallery-dl writes for Pixiv/Reddit/URLs.
const FORBIDDEN_SEGMENT_CHARS = /[\\/:*?"<>|%\x00-\x1f\x7f]/;

function isValidSegment(segment: string): boolean {
  // 255 is Windows' own limit; TikTok names with a title and a hash run past 200.
  if (segment.length === 0 || segment.length > 255) return false;
  if (FORBIDDEN_SEGMENT_CHARS.test(segment)) return false;
  if (segment === "." || segment === "..") return false;
  if (segment.endsWith(".") || segment.endsWith(" ")) return false;
  if (segment.startsWith(".")) return false;
  return !isDeviceName(segment);
}

/** Splits a relative path from a query string. An empty string is the account folder itself. */
export function parseRelativePath(raw: string): string[] {
  if (raw === "") return [];
  if (raw.includes("\\") || raw.startsWith("/") || isAbsolute(raw)) {
    throw new MediaPathError("That path isn't valid.", 400);
  }
  const segments = raw.split("/");
  for (const segment of segments) {
    if (!isValidSegment(segment)) throw new MediaPathError("That path isn't valid.", 400);
  }
  return segments;
}

function isInsideDir(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(sep);
}

interface RealDir {
  real: string;
  mtimeMs: number;
  ino: number;
}

const REAL_DIRS = Symbol.for("gather.media.real-dirs");
const REAL_DIRS_MAX = 512;

function realDirs(): Map<string, RealDir> {
  const holder = globalThis as unknown as Record<symbol, Map<string, RealDir> | undefined>;
  return (holder[REAL_DIRS] ??= new Map());
}

/** Forgets where account folders really are, after one was renamed or files were deleted. */
export function invalidateMediaPathCache(): void {
  realDirs().clear();
}

/**
 * `realpath` of an account folder, which every file in it is checked against. A stale answer can only refuse a
 * file, never let one through: the file's own `realpath` is always read fresh.
 */
async function realAccountDir(accountDir: string): Promise<string | null> {
  const cache = realDirs();
  const info = await stat(accountDir).catch(() => null);
  const hit = cache.get(accountDir);
  if (info && hit && hit.mtimeMs === info.mtimeMs && hit.ino === info.ino) return hit.real;
  cache.delete(accountDir);
  if (!info) return null;
  const readAt = Date.now();
  const real = await realpath(accountDir).catch(() => null);
  if (real !== null && isSettled(info.mtimeMs, readAt)) {
    if (cache.size >= REAL_DIRS_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(accountDir, { real, mtimeMs: info.mtimeMs, ino: info.ino });
  }
  return real;
}

/**
 * Turns (account, relative path) into an absolute path that is guaranteed to sit inside that account's
 * folder. Throws instead of returning anything outside it, including through a symlink.
 */
export async function resolveMediaPath(
  mediaRoot: string,
  account: string,
  rawPath: string,
): Promise<{ accountDir: string; full: string; segments: string[] }> {
  if (!isValidFolderName(account) || isReserved(account)) {
    throw new MediaPathError("That account isn't valid.", 400);
  }
  const segments = parseRelativePath(rawPath);
  let accountDir: string;
  try {
    accountDir = resolveAccountDir(mediaRoot, account);
  } catch {
    throw new MediaPathError("That account isn't valid.", 400);
  }
  const full = resolve(accountDir, ...segments);
  if (segments.length > 0 && !isInsideDir(full, accountDir)) {
    throw new MediaPathError("That path isn't valid.", 400);
  }
  const [real, realAccount] = await Promise.all([
    realpath(full).catch(() => null),
    realAccountDir(accountDir),
  ]);
  if (real === null) throw new MediaPathError("That file doesn't exist.", 404);
  if (realAccount === null) throw new MediaPathError("That account doesn't exist.", 404);
  if (segments.length > 0 && !isInsideDir(real, realAccount)) {
    throw new MediaPathError("That path isn't valid.", 400);
  }
  return { accountDir, full, segments };
}

export type ByteRange = { start: number; end: number };

/**
 * Reads a single `Range: bytes=...` header. Returns null when the header should be ignored (absent,
 * malformed, or several ranges, which a video player never asks for) and "unsatisfiable" for a 416.
 */
export function parseRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  if (header === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart = "", rawEnd = ""] = match;
  if (rawStart === "" && rawEnd === "") return null;
  if (size === 0) return "unsatisfiable";
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (suffix === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

export function etagOf(info: { size: number; mtimeMs: number }): string {
  return `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
}

/** Folders and media files directly inside one account path. Everything else (sidecars, the archive) is left out. */
export async function listFolder(account: string, rawPath: string): Promise<FolderListing> {
  const settings = await getSettings();
  const { full } = await resolveMediaPath(settings.mediaRoot, account, rawPath);
  const info = await stat(full).catch(() => null);
  if (!info?.isDirectory()) throw new MediaPathError("That folder doesn't exist.", 404);

  const entries = await readdir(full, { withFileTypes: true });
  const folders: MediaFolder[] = [];
  const candidates: { name: string; kind: "image" | "video" }[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (isValidSegment(entry.name)) folders.push({ name: entry.name });
      continue;
    }
    const kind = entry.isFile() ? mediaKindOf(entry.name) : null;
    if (kind && isValidSegment(entry.name)) candidates.push({ name: entry.name, kind });
  }
  folders.sort((a, b) => compareNames(a.name, b.name));

  const files: MediaFile[] = [];
  for (let index = 0; index < candidates.length; index += 64) {
    const batch = candidates.slice(index, index + 64);
    const stats = await Promise.all(batch.map((item) => stat(join(full, item.name)).catch(() => null)));
    batch.forEach((item, position) => {
      const file = stats[position];
      if (file) files.push({ name: item.name, size: file.size, mtimeMs: file.mtimeMs, kind: item.kind });
    });
  }
  return { folders, files };
}

/** A media file's absolute path plus its stat, for the file route and the details panel. */
export async function statMediaFile(account: string, rawPath: string) {
  const settings = await getSettings();
  const resolved = await resolveMediaPath(settings.mediaRoot, account, rawPath);
  const name = resolved.segments.at(-1);
  if (name === undefined || mediaKindOf(name) === null) {
    throw new MediaPathError("That isn't a media file.", 400);
  }
  const info = await stat(resolved.full).catch(() => null);
  if (!info?.isFile()) throw new MediaPathError("That file doesn't exist.", 404);
  return { full: resolved.full, name, info };
}

/** Permanent delete, for `npm run dev`. The packaged app moves files to the Recycle Bin from the shell instead. */
export async function deleteMediaFile(account: string, rawPath: string): Promise<void> {
  const { full } = await statMediaFile(account, rawPath);
  await unlink(full);
  invalidateMediaPathCache();
}
