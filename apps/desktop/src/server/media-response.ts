import "server-only";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { DriveAuthError } from "@/server/drive/auth";
import { getDriveThumbnail, streamDriveFileRange } from "@/server/drive/cache";
import { findDriveFile } from "@/server/drive/catalog";
import { DriveApiError } from "@/server/drive/client";
import { DriveIntegrityError, DriveKeyError } from "@/server/drive/crypto";
import { isDriveEnabled } from "@/server/drive/settings";
import { etagOf, MediaPathError, mimeTypeOf, parseRange, parseRelativePath, statMediaFile } from "@/server/media";
import type { ByteRange } from "@/server/media";
import { isReserved, isValidFolderName } from "@/server/paths";
import { cachedThumbnail, getThumbnail, parseThumbSize } from "@/server/thumbs";
import type { ThumbSize } from "@/server/thumbs";

/**
 * What `GET /api/media` answers, without saying how it is sent: the app's route turns it into a `Response`, the
 * phone gateway writes it straight to its socket.
 */
export interface MediaAnswer {
  status: number;
  headers: Record<string, string>;
  body: MediaBody;
}

export type MediaBody =
  | null
  | { kind: "bytes"; bytes: Buffer }
  | { kind: "file"; path: string; start: number; end: number }
  | { kind: "stream"; stream: ReadableStream<Uint8Array> };

export interface MediaRequestHeaders {
  range: string | null;
  ifNoneMatch: string | null;
}

/** A file to answer with, wherever it is. */
interface Source {
  name: string;
  size: number;
  mtimeMs: number;
  modified: Date;
  isVideo: boolean;
  thumbnail(size: ThumbSize): Promise<Buffer | null>;
  body(range: ByteRange): Promise<MediaBody>;
}

function fail(error: string, status: number): MediaAnswer {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: { kind: "bytes", bytes: Buffer.from(JSON.stringify({ ok: false, error })) },
  };
}

const DRIVE_STATUS: Partial<Record<DriveApiError["kind"], number>> = { auth: 401, not_found: 404, offline: 503, rate_limit: 503 };

function driveError(error: unknown): MediaAnswer {
  if (error instanceof DriveKeyError) return fail(error.message, 403);
  if (error instanceof DriveIntegrityError) return fail(error.message, 502);
  if (error instanceof DriveAuthError) return fail(error.message, error.kind === "offline" ? 503 : 401);
  if (error instanceof DriveApiError) return fail(error.message, DRIVE_STATUS[error.kind] ?? 502);
  console.error("grabberX: could not read a Google Drive media file.", error);
  return fail("That file couldn't be loaded from Google Drive.", 502);
}

async function answer(params: URLSearchParams, request: MediaRequestHeaders, source: Source): Promise<MediaAnswer> {
  const etag = etagOf(source);
  // A URL that names the file's version (`v` = the etag the grid already knows) can never change, so the
  // browser keeps it for good and a revisited folder paints from its cache without asking again.
  const versioned = params.get("v") === etag.replaceAll('"', "");
  const common = {
    etag,
    "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
    "x-content-type-options": "nosniff",
    "last-modified": source.modified.toUTCString(),
  };
  if (request.ifNoneMatch === etag) return { status: 304, headers: common, body: null };

  const thumb = params.get("thumb");
  if (thumb !== null) {
    const thumbSize = parseThumbSize(thumb);
    if (thumbSize === null) return fail("That thumbnail size isn't available.", 400);
    const bytes = await source.thumbnail(thumbSize);
    if (bytes === null) return source.isVideo ? fail("No poster yet.", 404) : fail("Thumbnails are unavailable.", 501);
    return { status: 200, headers: { ...common, "content-type": "image/webp", "content-length": String(bytes.length) }, body: { kind: "bytes", bytes } };
  }

  const { name, size } = source;
  const range = parseRange(request.range, size);
  if (range === "unsatisfiable") return { status: 416, headers: { ...common, "content-range": `bytes */${size}` }, body: null };
  const headers: Record<string, string> = {
    ...common,
    "content-type": mimeTypeOf(name) ?? "application/octet-stream",
    "accept-ranges": "bytes",
    ...(params.get("download") === "1" ? { "content-disposition": `attachment; filename="${name.replace(/[^\w.()-]/g, "_")}"` } : {}),
    "content-length": String(size === 0 ? 0 : (range?.end ?? size - 1) - (range?.start ?? 0) + 1),
    ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${size}` } : {}),
  };
  const body = size === 0 ? null : await source.body({ start: range?.start ?? 0, end: range?.end ?? size - 1 });
  return { status: range ? 206 : 200, headers, body };
}

function driveAnswer(params: URLSearchParams, request: MediaRequestHeaders, entry: DriveFileEntry): Promise<MediaAnswer> {
  return answer(params, request, {
    name: entry.name,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    modified: new Date(entry.mtimeMs),
    isVideo: entry.kind === "video",
    thumbnail: (size) => getDriveThumbnail(entry, size),
    body: async ({ start, end }) => ({ kind: "stream", stream: await streamDriveFileRange(entry, start, end) }),
  }).catch(driveError);
}

/** The copy on Drive of a file that is no longer on this PC, or null. */
async function onDrive(account: string, path: string): Promise<DriveFileEntry | null> {
  if (!(await isDriveEnabled()) || !isValidFolderName(account) || isReserved(account)) return null;
  try {
    return (await findDriveFile(account, parseRelativePath(path).join("/"))) ?? null;
  } catch {
    // An invalid relative path keeps the local 400/404 answer.
    return null;
  }
}

export async function mediaAnswer(params: URLSearchParams, request: MediaRequestHeaders): Promise<MediaAnswer> {
  const account = params.get("account") ?? "";
  const path = params.get("path") ?? "";

  let file: Awaited<ReturnType<typeof statMediaFile>>;
  try {
    file = await statMediaFile(account, path);
  } catch (error) {
    if (error instanceof MediaPathError) {
      const remote = error.status === 404 ? await onDrive(account, path) : null;
      return remote ? driveAnswer(params, request, remote) : fail(error.message, error.status);
    }
    console.error("grabberX: could not read a media file.", error);
    return fail("That file couldn't be read.", 500);
  }

  const { full, name, info } = file;
  const isVideo = mimeTypeOf(name)?.startsWith("video/") ?? false;
  return answer(params, request, {
    name,
    size: info.size,
    mtimeMs: info.mtimeMs,
    modified: info.mtime,
    isVideo,
    // A video's poster comes from a browser capture or the ffmpeg warmer; until then the tile plays its metadata.
    thumbnail: (size) => (isVideo ? cachedThumbnail(full, 480, info) : getThumbnail(full, size, info)),
    body: async (range) => ({ kind: "file", path: full, ...range }),
  });
}
