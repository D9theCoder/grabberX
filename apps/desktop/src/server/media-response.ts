import "server-only";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { DriveAuthError } from "@/server/drive/auth";
import { getDriveThumbnail, streamDriveFileRange } from "@/server/drive/cache";
import { findDriveFile } from "@/server/drive/catalog";
import { DriveApiError } from "@/server/drive/client";
import { DriveIntegrityError, DriveKeyError } from "@/server/drive/crypto";
import { isDriveEnabled } from "@/server/drive/settings";
import {
  etagOf,
  MediaPathError,
  mimeTypeOf,
  parseRange,
  parseRelativePath,
  statMediaFile,
} from "@/server/media";
import { isReserved, isValidFolderName } from "@/server/paths";
import { cachedThumbnail, getThumbnail, parseThumbSize } from "@/server/thumbs";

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

function fail(error: string, status: number): MediaAnswer {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: { kind: "bytes", bytes: Buffer.from(JSON.stringify({ ok: false, error })) },
  };
}

function driveError(error: unknown): MediaAnswer {
  if (error instanceof DriveKeyError) return fail(error.message, 403);
  if (error instanceof DriveIntegrityError) return fail(error.message, 502);
  if (error instanceof DriveAuthError) {
    return fail(error.message, error.kind === "offline" ? 503 : 401);
  }
  if (error instanceof DriveApiError) {
    if (error.kind === "auth") return fail(error.message, 401);
    if (error.kind === "not_found") return fail(error.message, 404);
    if (error.kind === "offline" || error.kind === "rate_limit") return fail(error.message, 503);
    return fail(error.message, 502);
  }
  console.error("grabberX: could not read a Google Drive media file.", error);
  return fail("That file couldn't be loaded from Google Drive.", 502);
}

function cacheHeaders(params: URLSearchParams, file: { size: number; mtimeMs: number }, modified: Date) {
  const etag = etagOf(file);
  // A URL that names the file's version (`v` = the etag the grid already knows) can never change, so the
  // browser keeps it for good and a revisited folder paints from its cache without asking again.
  const versioned = params.get("v") === etag.replaceAll('"', "");
  return {
    etag,
    "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
    "x-content-type-options": "nosniff",
    "last-modified": modified.toUTCString(),
  };
}

function thumbnailAnswer(common: Record<string, string>, bytes: Buffer): MediaAnswer {
  return {
    status: 200,
    headers: { ...common, "content-type": "image/webp", "content-length": String(bytes.length) },
    body: { kind: "bytes", bytes },
  };
}

function fileHeaders(
  params: URLSearchParams,
  common: Record<string, string>,
  name: string,
  size: number,
  range: { start: number; end: number } | null,
): Record<string, string> {
  return {
    ...common,
    "content-type": mimeTypeOf(name) ?? "application/octet-stream",
    "accept-ranges": "bytes",
    ...(params.get("download") === "1"
      ? { "content-disposition": `attachment; filename="${name.replace(/[^\w.()-]/g, "_")}"` }
      : {}),
    "content-length": String(size === 0 ? 0 : (range?.end ?? size - 1) - (range?.start ?? 0) + 1),
    ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${size}` } : {}),
  };
}

function unsatisfiable(common: Record<string, string>, size: number): MediaAnswer {
  return { status: 416, headers: { ...common, "content-range": `bytes */${size}` }, body: null };
}

async function driveAnswer(
  params: URLSearchParams,
  request: MediaRequestHeaders,
  entry: DriveFileEntry,
): Promise<MediaAnswer> {
  const common = cacheHeaders(params, entry, new Date(entry.mtimeMs));
  if (request.ifNoneMatch === common.etag) return { status: 304, headers: common, body: null };

  const thumbParam = params.get("thumb");
  if (thumbParam !== null) {
    const size = parseThumbSize(thumbParam);
    if (size === null) return fail("That thumbnail size isn't available.", 400);
    try {
      const bytes = await getDriveThumbnail(entry, size);
      if (bytes === null) {
        return entry.kind === "video" ? fail("No poster yet.", 404) : fail("Thumbnails are unavailable.", 501);
      }
      return thumbnailAnswer(common, bytes);
    } catch (error) {
      return driveError(error);
    }
  }

  const range = parseRange(request.range, entry.size);
  if (range === "unsatisfiable") return unsatisfiable(common, entry.size);
  try {
    const stream =
      entry.size === 0 ? null : await streamDriveFileRange(entry, range?.start ?? 0, range?.end ?? entry.size - 1);
    return {
      status: range ? 206 : 200,
      headers: fileHeaders(params, common, entry.name, entry.size, range),
      body: stream ? { kind: "stream", stream } : null,
    };
  } catch (error) {
    return driveError(error);
  }
}

export async function mediaAnswer(params: URLSearchParams, request: MediaRequestHeaders): Promise<MediaAnswer> {
  const account = params.get("account") ?? "";
  const path = params.get("path") ?? "";

  let file: Awaited<ReturnType<typeof statMediaFile>>;
  try {
    file = await statMediaFile(account, path);
  } catch (error) {
    if (error instanceof MediaPathError && error.status === 404 && (await isDriveEnabled())) {
      if (isValidFolderName(account) && !isReserved(account)) {
        try {
          const normalized = parseRelativePath(path).join("/");
          const remote = await findDriveFile(account, normalized);
          if (remote) return driveAnswer(params, request, remote);
        } catch {
          // Invalid relative path: fall through to original 400/404 response.
        }
      }
    }
    if (error instanceof MediaPathError) return fail(error.message, error.status);
    console.error("grabberX: could not read a media file.", error);
    return fail("That file couldn't be read.", 500);
  }

  const common = cacheHeaders(params, file.info, file.info.mtime);
  if (request.ifNoneMatch === common.etag) return { status: 304, headers: common, body: null };

  const thumbParam = params.get("thumb");
  if (thumbParam !== null) {
    const size = parseThumbSize(thumbParam);
    if (size === null) return fail("That thumbnail size isn't available.", 400);
    const isVideo = mimeTypeOf(file.name)?.startsWith("video/") ?? false;
    // A video's poster comes from a browser capture or the ffmpeg warmer; until then the tile plays its metadata.
    const bytes = isVideo ? await cachedThumbnail(file.full, 480, file.info) : await getThumbnail(file.full, size, file.info);
    if (bytes === null) {
      return isVideo ? fail("No poster yet.", 404) : fail("Thumbnails are unavailable.", 501);
    }
    return thumbnailAnswer(common, bytes);
  }

  const { size } = file.info;
  const range = parseRange(request.range, size);
  if (range === "unsatisfiable") return unsatisfiable(common, size);
  return {
    status: range ? 206 : 200,
    headers: fileHeaders(params, common, file.name, size, range),
    body: size === 0 ? null : { kind: "file", path: file.full, start: range?.start ?? 0, end: range?.end ?? size - 1 },
  };
}
