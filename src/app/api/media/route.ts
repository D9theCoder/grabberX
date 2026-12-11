import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import type { DriveFileEntry } from "@/lib/drive";
import { DriveAuthError } from "@/server/drive/auth";
import { getCachedOrFetchDriveFile, getDriveThumbnail, readDriveFileRange } from "@/server/drive/cache";
import { findDriveFile } from "@/server/drive/catalog";
import { DriveApiError } from "@/server/drive/client";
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

export const dynamic = "force-dynamic";

function fail(error: string, status: number, headers?: Record<string, string>): Response {
  return Response.json({ ok: false, error }, { status, headers });
}

function driveErrorResponse(error: unknown): Response {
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

async function serveDriveMedia(request: Request, params: URLSearchParams, entry: DriveFileEntry): Promise<Response> {
  const etag = etagOf({ size: entry.size, mtimeMs: entry.mtimeMs });
  const versioned = params.get("v") === etag.replaceAll('"', "");
  const common = {
    etag,
    "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
    "x-content-type-options": "nosniff",
    "last-modified": new Date(entry.mtimeMs).toUTCString(),
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: common });
  }

  const thumbParam = params.get("thumb");
  if (thumbParam !== null) {
    const size = parseThumbSize(thumbParam);
    if (size === null) return fail("That thumbnail size isn't available.", 400);
    try {
      const bytes = await getDriveThumbnail(entry, size);
      if (bytes === null) {
        return entry.kind === "video" ? fail("No poster yet.", 404) : fail("Thumbnails are unavailable.", 501);
      }
      return new Response(new Uint8Array(bytes), {
        headers: { ...common, "content-type": "image/webp", "content-length": String(bytes.length) },
      });
    } catch (error) {
      return driveErrorResponse(error);
    }
  }

  const contentType = mimeTypeOf(entry.name) ?? "application/octet-stream";
  const range = parseRange(request.headers.get("range"), entry.size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...common, "content-range": `bytes */${entry.size}` },
    });
  }

  try {
    if (range) {
      const slice = await readDriveFileRange(entry, range.start, range.end);
      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: {
          ...common,
          "content-type": contentType,
          "accept-ranges": "bytes",
          "content-length": String(slice.length),
          "content-range": `bytes ${range.start}-${range.start + slice.length - 1}/${entry.size}`,
        },
      });
    }

    const cachedPath = await getCachedOrFetchDriveFile(entry);
    const body =
      entry.size === 0 ? null : (Readable.toWeb(createReadStream(cachedPath)) as ReadableStream);
    return new Response(body, {
      status: 200,
      headers: {
        ...common,
        "content-type": contentType,
        "accept-ranges": "bytes",
        ...(params.get("download") === "1"
          ? { "content-disposition": `attachment; filename="${entry.name.replace(/[^\w.()-]/g, "_")}"` }
          : {}),
        "content-length": String(entry.size),
      },
    });
  } catch (error) {
    return driveErrorResponse(error);
  }
}

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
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
          if (remote) return serveDriveMedia(request, params, remote);
        } catch {
          // Invalid relative path: fall through to original 400/404 response.
        }
      }
    }
    if (error instanceof MediaPathError) return fail(error.message, error.status);
    console.error("grabberX: could not read a media file.", error);
    return fail("That file couldn't be read.", 500);
  }

  const etag = etagOf(file.info);
  // A URL that names the file's version (`v` = the etag the grid already knows) can never change, so the
  // browser keeps it for good and a revisited folder paints from its cache without asking again.
  const versioned = params.get("v") === etag.replaceAll('"', "");
  const common = {
    etag,
    "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
    "x-content-type-options": "nosniff",
    "last-modified": file.info.mtime.toUTCString(),
  };
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: common });
  }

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
    return new Response(new Uint8Array(bytes), {
      headers: { ...common, "content-type": "image/webp", "content-length": String(bytes.length) },
    });
  }

  const contentType = mimeTypeOf(file.name) ?? "application/octet-stream";
  const range = parseRange(request.headers.get("range"), file.info.size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...common, "content-range": `bytes */${file.info.size}` },
    });
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? file.info.size - 1;
  const body =
    file.info.size === 0
      ? null
      : (Readable.toWeb(createReadStream(file.full, { start, end })) as ReadableStream);
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...common,
      "content-type": contentType,
      "accept-ranges": "bytes",
      ...(params.get("download") === "1"
        ? { "content-disposition": `attachment; filename="${file.name.replace(/[^\w.()-]/g, "_")}"` }
        : {}),
      "content-length": String(file.info.size === 0 ? 0 : end - start + 1),
      ...(range ? { "content-range": `bytes ${start}-${end}/${file.info.size}` } : {}),
    },
  });
}
