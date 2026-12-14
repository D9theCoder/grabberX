import "server-only";
import { createWriteStream } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import type { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { isDriveSyncableFile } from "@grabberx/shared/lib/drive";
import { DriveAuthError, getValidDriveAccessToken, markDriveAuthExpired } from "@/server/drive/auth";
import { driveApiBase } from "@/server/drive/settings";

const FOLDER_MIME = "application/vnd.google-apps.folder";
/** Resumable upload chunk size (must be a multiple of 256 KB per Google Drive spec). */
const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export type DriveApiErrorKind = "auth" | "rate_limit" | "offline" | "not_found" | "storage_full" | "other";

export class DriveApiError extends Error {
  constructor(
    readonly kind: DriveApiErrorKind,
    message: string,
    readonly status: number = 0,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface DriveRemoteItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  appProperties?: Record<string, string>;
  imageMediaMetadata?: { width?: number; height?: number };
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
}

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) return dateMs - Date.now();
  return undefined;
}

async function classifyFailure(response: Response): Promise<DriveApiError> {
  const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
  const text = await response.text().catch(() => "");
  let reason = "";
  let message = text.slice(0, 200);
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string; errors?: Array<{ reason?: string }> } };
    if (parsed.error?.message) message = parsed.error.message;
    reason = parsed.error?.errors?.[0]?.reason ?? "";
  } catch {
    // Plain text response.
  }
  if (response.status === 401) {
    return new DriveApiError("auth", message || "Google sign-in expired.", 401);
  }
  if (response.status === 404) {
    return new DriveApiError("not_found", message || "File not found on Google Drive.", 404);
  }
  if (response.status === 403 && reason === "storageQuotaExceeded") {
    return new DriveApiError("storage_full", "Google Drive is full.", 403);
  }
  if (
    response.status === 429 ||
    (response.status === 403 && (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || reason === "quotaExceeded"))
  ) {
    return new DriveApiError("rate_limit", message || "Google Drive rate limit reached.", response.status, retryAfterMs);
  }
  return new DriveApiError("other", message || `Google Drive returned ${response.status}.`, response.status, retryAfterMs);
}

/**
 * Authenticated fetch against Google Drive. On a 401, refreshes the access token once and retries.
 * Converts network failures into `DriveApiError("offline")`.
 */
async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  let token: string;
  try {
    token = await getValidDriveAccessToken(false);
  } catch (error) {
    if (error instanceof DriveAuthError) {
      throw new DriveApiError(error.kind === "offline" ? "offline" : "auth", error.message);
    }
    throw error;
  }

  const doRequest = async (bearer: string): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${bearer}`);
    try {
      return await fetch(url, { ...init, headers });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new DriveApiError("offline", "Can't reach Google Drive.");
    }
  };

  let response = await doRequest(token);
  if (response.status === 401) {
    try {
      token = await getValidDriveAccessToken(true);
    } catch (error) {
      if (error instanceof DriveAuthError) {
        throw new DriveApiError(error.kind === "offline" ? "offline" : "auth", error.message);
      }
      throw error;
    }
    response = await doRequest(token);
    if (response.status === 401) {
      await markDriveAuthExpired();
      throw new DriveApiError("auth", "Google sign-in expired. Sign in again in Settings.", 401);
    }
  }
  return response;
}

/** Finds an existing non-trashed folder by name under `parentId` (or Drive root), or creates it. */
export async function findOrCreateDriveFolder(name: string, parentId?: string, signal?: AbortSignal): Promise<string> {
  const parts = [
    `mimeType = '${FOLDER_MIME}'`,
    `name = '${escapeQueryValue(name)}'`,
    "trashed = false",
    ...(parentId ? [`'${escapeQueryValue(parentId)}' in parents`] : ["'root' in parents"]),
  ];
  const searchUrl = new URL(`${driveApiBase()}/drive/v3/files`);
  searchUrl.searchParams.set("q", parts.join(" and "));
  searchUrl.searchParams.set("fields", "files(id,name)");
  searchUrl.searchParams.set("pageSize", "10");

  const found = await driveFetch(searchUrl.toString(), { signal });
  if (!found.ok) throw await classifyFailure(found);
  const list = (await found.json()) as { files?: Array<{ id: string; name: string }> };
  if (list.files && list.files.length > 0) return list.files[0]!.id;
  return createDriveFolder(name, parentId, undefined, signal);
}

export async function createDriveFolder(
  name: string,
  parentId?: string,
  appProperties?: Record<string, string>,
  signal?: AbortSignal,
): Promise<string> {
  const createRes = await driveFetch(`${driveApiBase()}/drive/v3/files?fields=id`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name,
      mimeType: FOLDER_MIME,
      ...(parentId ? { parents: [parentId] } : {}),
      ...(appProperties ? { appProperties } : {}),
    }),
    signal,
  });
  if (!createRes.ok) throw await classifyFailure(createRes);
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

/** Metadata only: nothing here can delete or rewrite a file's content. */
async function patchDriveFile(fileId: string, patch: object, signal?: AbortSignal): Promise<void> {
  const url = `${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name`;
  const res = await driveFetch(url, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
    signal,
  });
  if (!res.ok) throw await classifyFailure(res);
}

/** Renames an existing Drive folder in place. */
export async function renameDriveFolder(folderId: string, newName: string, signal?: AbortSignal): Promise<void> {
  await patchDriveFile(folderId, { name: newName }, signal);
}

/** Sets custom properties; Drive removes the ones given as null. */
export async function setDriveProperties(
  fileId: string,
  appProperties: Record<string, string | null>,
  signal?: AbortSignal,
): Promise<void> {
  await patchDriveFile(fileId, { appProperties }, signal);
}

/** Verifies a remembered folder ID still exists and is not trashed. */
export async function verifyDriveFolder(folderId: string, signal?: AbortSignal): Promise<boolean> {
  const url = `${driveApiBase()}/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,trashed,mimeType`;
  const res = await driveFetch(url, { signal });
  if (res.status === 404) return false;
  if (!res.ok) throw await classifyFailure(res);
  const body = (await res.json()) as { id?: string; trashed?: boolean; mimeType?: string };
  return Boolean(body.id && !body.trashed && body.mimeType === FOLDER_MIME);
}

/** Lists all non-trashed children (files and subfolders) inside one Drive folder. */
export async function listDriveFolderChildren(folderId: string, signal?: AbortSignal): Promise<DriveRemoteItem[]> {
  const items: DriveRemoteItem[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL(`${driveApiBase()}/drive/v3/files`);
    url.searchParams.set("q", `'${escapeQueryValue(folderId)}' in parents and trashed = false`);
    url.searchParams.set(
      "fields",
      "nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink,appProperties,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis))",
    );
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const res = await driveFetch(url.toString(), { signal });
    if (!res.ok) throw await classifyFailure(res);
    const body = (await res.json()) as { files?: DriveRemoteItem[]; nextPageToken?: string };
    if (body.files) items.push(...body.files);
    pageToken = body.nextPageToken;
  } while (pageToken);
  return items;
}

export interface UploadDriveFileOptions {
  parentId: string;
  name: string;
  mimeType: string;
  filePath: string;
  size: number;
  mtimeMs: number;
  appProperties: Record<string, string>;
  /** A resumable session saved from an earlier, interrupted attempt at this same file. */
  sessionUri?: string;
  /** Told when a session worth resuming opens, and with `null` when Google has dropped one. */
  onSession?: (uri: string | null) => Promise<void>;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  /**
   * Uploads the file encrypted: the bytes, name and properties come from the sealed form, so Drive is told none of the
   * plain ones. `resuming` asks for the form the saved session was opened with.
   */
  seal?: (resuming: boolean) => SealedUpload;
  signal?: AbortSignal;
}

export interface SealedUpload {
  name: string;
  /** Bytes of the encrypted file. */
  size: number;
  appProperties: Record<string, string>;
  /** Fills `target` from byte `position` of the encrypted file, reading the local file as it goes. */
  read(source: FileHandle, target: Buffer, position: number, length: number): Promise<number>;
}

const SEALED_MIME = "application/octet-stream";

/** What actually goes to Drive: the file as it is, or its sealed form. */
interface Payload {
  size: number;
  mimeType: string;
  metadata: object;
  read(source: FileHandle, target: Buffer, position: number, length: number): Promise<number>;
}

function payloadOf(options: UploadDriveFileOptions, sealed: SealedUpload | null): Payload {
  if (sealed) {
    return {
      size: sealed.size,
      mimeType: SEALED_MIME,
      // No modifiedTime: the file's own date is in the sealed record.
      metadata: { name: sealed.name, parents: [options.parentId], appProperties: sealed.appProperties },
      read: (source, target, position, length) => sealed.read(source, target, position, length),
    };
  }
  return {
    size: options.size,
    mimeType: options.mimeType,
    metadata: {
      name: options.name,
      parents: [options.parentId],
      modifiedTime: new Date(options.mtimeMs).toISOString(),
      appProperties: options.appProperties,
    },
    read: async (source, target, position, length) => (await source.read(target, 0, length, position)).bytesRead,
  };
}

/** The offset a 308 answer asks to continue from. No `Range` header means Google holds nothing yet. */
function receivedBytes(response: Response): number {
  const match = /^bytes=0-(\d+)$/.exec(response.headers.get("range") ?? "");
  return match ? Number(match[1]) + 1 : 0;
}

/** Google wants a new session after a 4xx, but not after one that only says to wait, sign in or free up space. */
function sessionIsGone(failure: DriveApiError): boolean {
  if (failure.kind === "rate_limit" || failure.kind === "storage_full" || failure.kind === "auth") return false;
  return failure.status >= 400 && failure.status < 500;
}

/** Asks a saved session how far it got. Null when Google no longer has it. */
async function queryUploadSession(
  uri: string,
  size: number,
  signal?: AbortSignal,
): Promise<{ item: DriveRemoteItem } | { offset: number } | null> {
  const res = await driveFetch(uri, {
    method: "PUT",
    headers: { "content-range": `bytes */${size}`, "content-length": "0" },
    body: new Uint8Array(0),
    signal,
  });
  if (res.status === 308) return { offset: receivedBytes(res) };
  if (res.ok) return { item: (await res.json()) as DriveRemoteItem };
  const failure = await classifyFailure(res);
  if (sessionIsGone(failure)) return null;
  throw failure;
}

async function openUploadSession(options: UploadDriveFileOptions, payload: Payload): Promise<string> {
  const initUrl = `${driveApiBase()}/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,thumbnailLink,appProperties,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)`;
  const initRes = await driveFetch(initUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-type": payload.mimeType,
      "x-upload-content-length": String(payload.size),
    },
    body: JSON.stringify(payload.metadata),
    signal: options.signal,
  });
  if (!initRes.ok) throw await classifyFailure(initRes);
  const uploadUri = initRes.headers.get("location");
  if (!uploadUri) throw new DriveApiError("other", "Google Drive did not return an upload session URL.");
  // A file that fits in one chunk has nothing to resume.
  if (payload.size > UPLOAD_CHUNK_BYTES) await options.onSession?.(uploadUri);
  return uploadUri;
}

/**
 * Uploads one media file to Google Drive via resumable upload, streaming chunks from disk and continuing an
 * earlier session where Google left off.
 * Hard-refuses `archive.sqlite3` and any non-media file. Never modifies or deletes local or Drive files.
 */
export async function uploadDriveFile(options: UploadDriveFileOptions): Promise<DriveRemoteItem> {
  const fileBase = basename(options.filePath);
  if (!isDriveSyncableFile(options.name) || !isDriveSyncableFile(fileBase)) {
    throw new Error(`Refusing to upload non-media file "${options.name}" to Google Drive.`);
  }

  let payload = payloadOf(options, options.seal?.(Boolean(options.sessionUri)) ?? null);
  const resumed = options.sessionUri ? await queryUploadSession(options.sessionUri, payload.size, options.signal) : null;
  if (resumed && "item" in resumed) return resumed.item;
  if (options.sessionUri && !resumed) {
    await options.onSession?.(null);
    // A new session never reuses the old one's salt.
    payload = payloadOf(options, options.seal?.(false) ?? null);
  }
  const uploadUri = resumed && options.sessionUri ? options.sessionUri : await openUploadSession(options, payload);
  const total = payload.size;

  const handle = await open(options.filePath, "r");
  try {
    if (total === 0) {
      const emptyRes = await driveFetch(uploadUri, {
        method: "PUT",
        headers: { "content-type": payload.mimeType, "content-length": "0" },
        body: new Uint8Array(0),
        signal: options.signal,
      });
      if (!emptyRes.ok) throw await classifyFailure(emptyRes);
      return (await emptyRes.json()) as DriveRemoteItem;
    }

    let offset = resumed?.offset ?? 0;
    let stalled = 0;
    if (offset > 0) options.onProgress?.(offset, total);
    const buffer = Buffer.allocUnsafe(Math.min(UPLOAD_CHUNK_BYTES, total));
    while (offset < total) {
      const toRead = Math.min(buffer.length, total - offset);
      const bytesRead = await payload.read(handle, buffer, offset, toRead);
      if (bytesRead <= 0) break;
      const end = offset + bytesRead - 1;
      const chunk = new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
      const putRes = await driveFetch(uploadUri, {
        method: "PUT",
        headers: {
          "content-type": payload.mimeType,
          "content-length": String(bytesRead),
          "content-range": `bytes ${offset}-${end}/${total}`,
        },
        body: chunk,
        signal: options.signal,
      });
      if (putRes.status === 308) {
        const received = receivedBytes(putRes);
        stalled = received > offset ? 0 : stalled + 1;
        if (stalled >= 3) throw new DriveApiError("other", "Google Drive stopped accepting this file.");
        offset = received;
        options.onProgress?.(offset, total);
        continue;
      }
      if (putRes.ok) {
        options.onProgress?.(total, total);
        return (await putRes.json()) as DriveRemoteItem;
      }
      const failure = await classifyFailure(putRes);
      if (sessionIsGone(failure)) await options.onSession?.(null);
      throw failure;
    }
    throw new DriveApiError("other", "Upload ended before Google Drive confirmed the file.");
  } finally {
    await handle.close();
  }
}

/** Downloads an exact byte range of a Drive file (`Range: bytes=start-end`) for instant seeking and chunk caching. */
export async function downloadDriveRange(fileId: string, start: number, end: number, signal?: AbortSignal): Promise<Buffer> {
  const url = `${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const res = await driveFetch(url, {
    headers: { range: `bytes=${start}-${end}` },
    signal,
  });
  if (res.status !== 206 && res.status !== 200) throw await classifyFailure(res);
  const full = Buffer.from(await res.arrayBuffer());
  if (res.status === 200) {
    // Fallback if a proxy or server ignored Range and returned the whole file.
    return full.subarray(start, end + 1);
  }
  return full;
}

/**
 * Streams a complete Drive file directly to disk via a temp file + atomic rename. `through` turns the bytes into what
 * should be stored; if it fails, nothing is kept.
 */
export async function downloadDriveToFile(fileId: string, destPath: string, through?: Transform, signal?: AbortSignal): Promise<void> {
  const url = `${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const res = await driveFetch(url, { signal });
  if (!res.ok) throw await classifyFailure(res);
  const temp = `${destPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const source = res.body
      ? Readable.fromWeb(res.body as unknown as NodeWebReadableStream)
      : Readable.from([Buffer.from(await res.arrayBuffer())]);
    if (through) await pipeline(source, through, createWriteStream(temp));
    else await pipeline(source, createWriteStream(temp));
    await rename(temp, destPath);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Fetches a Drive thumbnail link with the user's Bearer token (returns null on failure). */
export async function fetchDriveThumbnail(thumbnailLink: string, signal?: AbortSignal): Promise<Buffer | null> {
  try {
    const res = await driveFetch(thumbnailLink, { signal });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

export function isDriveFolderMime(mimeType: string): boolean {
  return mimeType === FOLDER_MIME;
}
