import "server-only";
import type { Stats } from "node:fs";
import { readdir, realpath, stat, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { FolderListing, MediaFile, MediaFolder } from "@grabberx/shared/lib/media-types";
import { compareNames } from "@grabberx/shared/lib/post-info";
import { isSettled } from "@/server/fs-stamp";
import { isDeviceName, isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { mapLimit, remember } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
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
  return MIME[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? null;
}

/**
 * Sizes and times of many files, in order, null for one that is gone. A batch at a time: one by one took seconds on
 * a big account, while a running download kept the disk busy.
 */
export function statAll(paths: readonly string[]): Promise<(Stats | null)[]> {
  return mapLimit(paths, 64, (path) => stat(path).catch(() => null));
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
  // A leading dot covers "." and ".." too.
  if (FORBIDDEN_SEGMENT_CHARS.test(segment) || segment.startsWith(".") || segment.endsWith(".") || segment.endsWith(" ")) return false;
  return !isDeviceName(segment);
}

/** Splits a relative path from a query string. An empty string is the account folder itself. */
export function parseRelativePath(raw: string): string[] {
  if (raw === "") return [];
  const segments = raw.split("/");
  if (raw.includes("\\") || raw.startsWith("/") || isAbsolute(raw) || !segments.every(isValidSegment)) {
    throw new MediaPathError("That path isn't valid.", 400);
  }
  return segments;
}

function isInsideDir(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(sep);
}

const realDirs = () =>
  globalSingleton("media.real-dirs", () => ({
    entries: new Map<string, { real: string; mtimeMs: number; ino: number }>(),
    inFlight: new Map<string, Promise<string | null>>(),
  }));

/** Forgets where account folders really are, after one was renamed or files were deleted. */
export function invalidateMediaPathCache(): void {
  const cache = realDirs();
  cache.entries.clear();
  cache.inFlight.clear();
}

/**
 * `realpath` of an account folder, which every file in it is checked against. A stale answer can only refuse a
 * file, never let one through: the file's own `realpath` is always read fresh. Concurrent requests for the same
 * account share one stat/realpath lookup.
 */
function realAccountDir(accountDir: string): Promise<string | null> {
  const { entries, inFlight } = realDirs();
  const pending = inFlight.get(accountDir);
  if (pending) return pending;
  const run = async (isCurrent: () => boolean): Promise<string | null> => {
    const info = await stat(accountDir).catch(() => null);
    const hit = entries.get(accountDir);
    if (info && hit && hit.mtimeMs === info.mtimeMs && hit.ino === info.ino) return hit.real;
    entries.delete(accountDir);
    if (!info) return null;
    const readAt = Date.now();
    const real = await realpath(accountDir).catch(() => null);
    if (real !== null && isSettled(info.mtimeMs, readAt) && isCurrent()) {
      remember(entries, accountDir, { real, mtimeMs: info.mtimeMs, ino: info.ino }, 512);
    }
    return real;
  };
  const job: Promise<string | null> = run(() => inFlight.get(accountDir) === job).finally(() => {
    if (inFlight.get(accountDir) === job) inFlight.delete(accountDir);
  });
  inFlight.set(accountDir, job);
  return job;
}

/**
 * Turns (account, relative path) into an absolute path that is guaranteed to sit inside that account's
 * folder. Throws instead of returning anything outside it, including through a symlink.
 */
export async function resolveMediaPath(mediaRoot: string, account: string, rawPath: string): Promise<{ accountDir: string; full: string; segments: string[] }> {
  const badAccount = () => new MediaPathError("That account isn't valid.", 400);
  if (!isValidFolderName(account) || isReserved(account)) throw badAccount();
  const segments = parseRelativePath(rawPath);
  let accountDir: string;
  try {
    accountDir = resolveAccountDir(mediaRoot, account);
  } catch {
    throw badAccount();
  }
  const full = resolve(accountDir, ...segments);
  if (segments.length > 0 && !isInsideDir(full, accountDir)) throw new MediaPathError("That path isn't valid.", 400);
  const [real, realAccount] = await Promise.all([realpath(full).catch(() => null), realAccountDir(accountDir)]);
  if (real === null) throw new MediaPathError("That file doesn't exist.", 404);
  if (realAccount === null) throw new MediaPathError("That account doesn't exist.", 404);
  if (segments.length > 0 && !isInsideDir(real, realAccount)) throw new MediaPathError("That path isn't valid.", 400);
  return { accountDir, full, segments };
}

export type ByteRange = { start: number; end: number };

/**
 * Reads a single `Range: bytes=...` header. Returns null when the header should be ignored (absent,
 * malformed, or several ranges, which a video player never asks for) and "unsatisfiable" for a 416.
 */
export function parseRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  const match = header === null ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart = "", rawEnd = ""] = match;
  if (rawStart === "" && rawEnd === "") return null;
  if (size === 0) return "unsatisfiable";
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    return suffix === 0 ? "unsatisfiable" : { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
  return start >= size || end < start ? "unsatisfiable" : { start, end };
}

export function etagOf(info: { size: number; mtimeMs: number }): string {
  return `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
}

/** Folders and media files directly inside one account path. Everything else (sidecars, the archive) is left out. */
export async function listFolder(account: string, rawPath: string): Promise<FolderListing> {
  const { full } = await resolveMediaPath((await getSettings()).mediaRoot, account, rawPath);
  const info = await stat(full).catch(() => null);
  if (!info?.isDirectory()) throw new MediaPathError("That folder doesn't exist.", 404);

  const entries = (await readdir(full, { withFileTypes: true })).filter((entry) => isValidSegment(entry.name));
  const folders: MediaFolder[] = entries.filter((entry) => entry.isDirectory()).map((entry) => ({ name: entry.name }));
  folders.sort((a, b) => compareNames(a.name, b.name));

  const candidates = entries.flatMap((entry) => {
    const kind = entry.isFile() ? mediaKindOf(entry.name) : null;
    return kind ? [{ name: entry.name, kind }] : [];
  });
  const stats = await statAll(candidates.map((item) => join(full, item.name)));
  const files: MediaFile[] = candidates.flatMap(({ name, kind }, index) => {
    const file = stats[index];
    return file ? [{ name, size: file.size, mtimeMs: file.mtimeMs, kind }] : [];
  });
  return { folders, files };
}

/** A media file's absolute path plus its stat, for the file route and the details panel. */
export async function statMediaFile(account: string, rawPath: string) {
  const resolved = await resolveMediaPath((await getSettings()).mediaRoot, account, rawPath);
  const name = resolved.segments.at(-1);
  if (name === undefined || mediaKindOf(name) === null) throw new MediaPathError("That isn't a media file.", 400);
  const info = await stat(resolved.full).catch(() => null);
  if (!info?.isFile()) throw new MediaPathError("That file doesn't exist.", 404);
  return { full: resolved.full, name, info };
}

/**
 * Where a media file of an account belongs, whether or not it is there now (a file to bring back from the Recycle
 * Bin). The path is checked as for any media file; its folder, when it exists, must really be inside the account.
 */
export async function mediaTargetPath(account: string, rawPath: string): Promise<string> {
  const segments = parseRelativePath(rawPath);
  const name = segments.at(-1);
  if (name === undefined || mediaKindOf(name) === null) throw new MediaPathError("That isn't a media file.", 400);
  const { accountDir } = await resolveMediaPath((await getSettings()).mediaRoot, account, "");
  const realAccount = await realAccountDir(accountDir);
  if (realAccount === null) throw new MediaPathError("That account doesn't exist.", 404);
  // Walk up to the nearest folder that exists: a symlink there must not lead out of the account.
  for (let depth = segments.length - 1; depth > 0; depth -= 1) {
    const folder = resolve(accountDir, ...segments.slice(0, depth));
    const real = await realpath(folder).catch(() => null);
    if (real === null) continue;
    if (!isInsideDir(real, realAccount)) throw new MediaPathError("That path isn't valid.", 400);
    break;
  }
  const full = resolve(accountDir, ...segments);
  if (!isInsideDir(full, accountDir)) throw new MediaPathError("That path isn't valid.", 400);
  return full;
}

/** Permanent delete, for `npm run dev`. The packaged app moves files to the Recycle Bin from the shell instead. */
export async function deleteMediaFile(account: string, rawPath: string): Promise<void> {
  const { full } = await statMediaFile(account, rawPath);
  await unlink(full);
  invalidateMediaPathCache();
}
