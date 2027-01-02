import "server-only";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import type { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { isDriveSyncableFile } from "@grabberx/shared/lib/drive";
import { DRIVE_FOLDER_MIME as FOLDER_MIME } from "@grabberx/shared/lib/drive-remote";
import type { DriveRemoteItem } from "@grabberx/shared/lib/drive-remote";
import { DriveAuthError, getValidDriveAccessToken, markDriveAuthExpired } from "@/server/drive/auth";
import { driveApiBase } from "@/server/drive/settings";
import { replaceFile } from "@/server/fs-retry";
import { tempNameFor } from "@/server/offline/cache";

/** Resumable upload chunk size (must be a multiple of 256 KB per Google Drive spec). */
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
/** Google's limit for sending a file and its name in one request. */
export const SINGLE_REQUEST_BYTES = 5 * 1024 * 1024;
const ITEM_FIELDS =
  "id,name,mimeType,size,modifiedTime,thumbnailLink,appProperties,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)";

type DriveApiErrorKind = "auth" | "rate_limit" | "offline" | "not_found" | "storage_full" | "other";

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

/** Errors that would fail every file the same way, so the pass stops instead of trying the rest. */
export function stopsThePass(error: unknown): boolean {
  return error instanceof DriveApiError && ["auth", "rate_limit", "offline", "storage_full"].includes(error.kind);
}

export function isDriveFolderMime(mimeType: string): boolean {
  return mimeType === FOLDER_MIME;
}

const escapeQueryValue = (value: string) => value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const dateMs = Date.parse(header);
  return dateMs > Date.now() ? dateMs - Date.now() : undefined;
}

async function classifyFailure(response: Response): Promise<DriveApiError> {
  const { status } = response;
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
  if (status === 401) return new DriveApiError("auth", message || "Google sign-in expired.", status);
  if (status === 404) return new DriveApiError("not_found", message || "File not found on Google Drive.", status);
  if (status === 403 && reason === "storageQuotaExceeded") return new DriveApiError("storage_full", "Google Drive is full.", status);
  if (status === 429 || (status === 403 && ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"].includes(reason))) {
    return new DriveApiError("rate_limit", message || "Google Drive rate limit reached.", status, retryAfterMs);
  }
  return new DriveApiError("other", message || `Google Drive answered with error ${status}.`, status, retryAfterMs);
}

async function accessToken(forceRefresh: boolean): Promise<string> {
  try {
    return await getValidDriveAccessToken(forceRefresh);
  } catch (error) {
    if (!(error instanceof DriveAuthError)) throw error;
    // A refresh Google failed to answer properly says nothing about the sign-in, so it is tried again later.
    const kind = error.kind === "offline" || error.kind === "other" ? error.kind : "auth";
    throw new DriveApiError(kind, error.message);
  }
}

/**
 * Authenticated fetch against Google Drive. On a 401, refreshes the access token once and retries.
 * Converts network failures into `DriveApiError("offline")`.
 * `decidesSignIn`: a second 401 means the sign-in has expired, which only Drive's own API can say.
 */
async function driveFetch(url: string, init: RequestInit = {}, { decidesSignIn = true } = {}): Promise<Response> {
  const request = async (bearer: string): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${bearer}`);
    try {
      return await fetch(url, { ...init, headers });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new DriveApiError("offline", "Can't reach Google Drive.");
    }
  };

  const bearer = await accessToken(false);
  let response = await request(bearer);
  if (response.status !== 401) return response;
  await response.body?.cancel();
  // Another upload may have renewed it while this one was on its way.
  const current = await accessToken(false);
  response = await request(current === bearer ? await accessToken(true) : current);
  if (response.status !== 401 || !decidesSignIn) return response;
  await markDriveAuthExpired();
  throw new DriveApiError("auth", "Google sign-in expired. Sign in again in Settings.", 401);
}

/** A request whose answer is JSON; anything but success throws. */
async function driveJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await driveFetch(url, init);
  if (!response.ok) throw await classifyFailure(response);
  return (await response.json()) as T;
}

const jsonRequest = (method: "POST" | "PATCH", body: object, signal?: AbortSignal, headers: Record<string, string> = {}): RequestInit => ({
  method,
  headers: { "content-type": "application/json; charset=UTF-8", ...headers },
  body: JSON.stringify(body),
  signal,
});

const fileUrl = (fileId: string, query: string) => `${driveApiBase()}/drive/v3/files/${encodeURIComponent(fileId)}?${query}`;

function listUrl(query: Record<string, string>): string {
  return `${driveApiBase()}/drive/v3/files?${new URLSearchParams(query)}`;
}

/** Finds an existing non-trashed folder by name under `parentId` (or Drive root), or creates it. */
export async function findOrCreateDriveFolder(name: string, parentId?: string, signal?: AbortSignal): Promise<string> {
  const q = [
    `mimeType = '${FOLDER_MIME}'`,
    `name = '${escapeQueryValue(name)}'`,
    "trashed = false",
    `'${escapeQueryValue(parentId ?? "root")}' in parents`,
  ].join(" and ");
  const found = await driveJson<{ files?: Array<{ id: string }> }>(listUrl({ q, fields: "files(id,name)", pageSize: "10" }), { signal });
  return found.files?.[0]?.id ?? createDriveFolder(name, parentId, undefined, signal);
}

export async function createDriveFolder(
  name: string,
  parentId?: string,
  appProperties?: Record<string, string>,
  signal?: AbortSignal,
): Promise<string> {
  const folder = { name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}), ...(appProperties ? { appProperties } : {}) };
  return (await driveJson<{ id: string }>(listUrl({ fields: "id" }), jsonRequest("POST", folder, signal))).id;
}

/** Metadata only: nothing here can rewrite a file's content, or delete it for good. */
async function patchDriveFile(fileId: string, patch: object, signal?: AbortSignal): Promise<void> {
  await driveJson(fileUrl(fileId, "fields=id,name"), jsonRequest("PATCH", patch, signal));
}

/** Renames an existing Drive folder in place. */
export function renameDriveFolder(folderId: string, newName: string, signal?: AbortSignal): Promise<void> {
  return patchDriveFile(folderId, { name: newName }, signal);
}

/** Sets custom properties; Drive removes the ones given as null. */
export function setDriveProperties(fileId: string, appProperties: Record<string, string | null>, signal?: AbortSignal): Promise<void> {
  return patchDriveFile(fileId, { appProperties }, signal);
}

/** Moves a file to Drive's trash, where Google keeps it for 30 days. One that is gone already counts as done. */
export async function trashDriveFile(fileId: string, signal?: AbortSignal): Promise<void> {
  try {
    await patchDriveFile(fileId, { trashed: true }, signal);
  } catch (error) {
    if (!(error instanceof DriveApiError && error.status === 404)) throw error;
  }
}

/** Verifies a remembered folder ID still exists and is not trashed. */
export async function verifyDriveFolder(folderId: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const folder = await driveJson<{ id?: string; trashed?: boolean; mimeType?: string }>(fileUrl(folderId, "fields=id,trashed,mimeType"), {
      signal,
    });
    return Boolean(folder.id && !folder.trashed && folder.mimeType === FOLDER_MIME);
  } catch (error) {
    if (error instanceof DriveApiError && error.status === 404) return false;
    throw error;
  }
}

/** Lists all non-trashed children (files and subfolders) inside one Drive folder. */
export async function listDriveFolderChildren(folderId: string, signal?: AbortSignal): Promise<DriveRemoteItem[]> {
  const items: DriveRemoteItem[] = [];
  let pageToken: string | undefined;
  do {
    const url = listUrl({
      q: `'${escapeQueryValue(folderId)}' in parents and trashed = false`,
      fields: `nextPageToken,files(${ITEM_FIELDS})`,
      pageSize: "1000",
      ...(pageToken ? { pageToken } : {}),
    });
    const page = await driveJson<{ files?: DriveRemoteItem[]; nextPageToken?: string }>(url, { signal });
    items.push(...(page.files ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
}

interface UploadDriveFileOptions {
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

/** What actually goes to Drive: the file as it is, or its sealed form. */
interface Payload {
  size: number;
  mimeType: string;
  metadata: object;
  read: SealedUpload["read"];
}

function payloadOf(options: UploadDriveFileOptions, resuming: boolean): Payload {
  const sealed = options.seal?.(resuming);
  if (sealed) {
    return {
      size: sealed.size,
      mimeType: "application/octet-stream",
      // No modifiedTime: the file's own date is in the sealed record.
      metadata: { name: sealed.name, parents: [options.parentId], appProperties: sealed.appProperties },
      read: (source, target, position, length) => sealed.read(source, target, position, length),
    };
  }
  const { name, parentId, mtimeMs, appProperties } = options;
  return {
    size: options.size,
    mimeType: options.mimeType,
    metadata: { name, parents: [parentId], modifiedTime: new Date(mtimeMs).toISOString(), appProperties },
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

const putBytes = (uri: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string>, signal?: AbortSignal) =>
  driveFetch(uri, { method: "PUT", headers: { ...headers, "content-length": String(body.byteLength) }, body, signal });

/** Asks a saved session how far it got. Null when Google no longer has it. */
async function queryUploadSession(uri: string, size: number, signal?: AbortSignal) {
  const res = await putBytes(uri, new Uint8Array(0), { "content-range": `bytes */${size}` }, signal);
  if (res.status === 308) return { offset: receivedBytes(res), item: null };
  if (res.ok) return { offset: size, item: (await res.json()) as DriveRemoteItem };
  const failure = await classifyFailure(res);
  if (sessionIsGone(failure)) return null;
  throw failure;
}

async function openUploadSession(options: UploadDriveFileOptions, payload: Payload): Promise<string> {
  const response = await driveFetch(
    `${driveApiBase()}/upload/drive/v3/files?uploadType=resumable&fields=${ITEM_FIELDS}`,
    jsonRequest("POST", payload.metadata, options.signal, {
      "x-upload-content-type": payload.mimeType,
      "x-upload-content-length": String(payload.size),
    }),
  );
  if (!response.ok) throw await classifyFailure(response);
  const uri = response.headers.get("location");
  if (!uri) throw new DriveApiError("other", "Google Drive did not return an upload session URL.");
  // A file that fits in one chunk has nothing to resume.
  if (payload.size > UPLOAD_CHUNK_BYTES) await options.onSession?.(uri);
  return uri;
}

/** Sends the file from `offset` on, one chunk at a time, until Google answers with the finished item. */
async function sendChunks(
  options: UploadDriveFileOptions,
  payload: Payload,
  uri: string,
  handle: FileHandle,
  offset: number,
): Promise<DriveRemoteItem> {
  const total = payload.size;
  const buffer = Buffer.allocUnsafe(Math.min(UPLOAD_CHUNK_BYTES, total));
  let stalled = 0;
  while (offset < total) {
    const bytesRead = await payload.read(handle, buffer, offset, Math.min(buffer.length, total - offset));
    if (bytesRead <= 0) break;
    const chunk = new Uint8Array(buffer.buffer as ArrayBuffer, buffer.byteOffset, bytesRead);
    const response = await putBytes(
      uri,
      chunk,
      { "content-type": payload.mimeType, "content-range": `bytes ${offset}-${offset + bytesRead - 1}/${total}` },
      options.signal,
    );
    if (response.status === 308) {
      const received = receivedBytes(response);
      stalled = received > offset ? 0 : stalled + 1;
      if (stalled >= 3) throw new DriveApiError("other", "Google Drive stopped accepting this file.");
      offset = received;
      options.onProgress?.(offset, total);
      continue;
    }
    if (response.ok) {
      options.onProgress?.(total, total);
      return (await response.json()) as DriveRemoteItem;
    }
    const failure = await classifyFailure(response);
    if (sessionIsGone(failure)) await options.onSession?.(null);
    throw failure;
  }
  throw new DriveApiError("other", "Upload ended before Google Drive confirmed the file.");
}

/** Sends a small file together with its name and properties, which takes one request where a session takes two. */
async function sendWhole(options: UploadDriveFileOptions, payload: Payload, handle: FileHandle): Promise<DriveRemoteItem> {
  const boundary = `grabberx-${randomUUID()}`;
  const head = Buffer.from(
    `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(payload.metadata)}\r\n` +
      `--${boundary}\r\ncontent-type: ${payload.mimeType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--`);
  const body = Buffer.alloc(head.length + payload.size + tail.length);
  head.copy(body);
  let filled = 0;
  while (filled < payload.size) {
    const at = head.length + filled;
    const bytesRead = await payload.read(handle, body.subarray(at, head.length + payload.size), filled, payload.size - filled);
    if (bytesRead <= 0) throw new Error("The file changed while it was being uploaded.");
    filled += bytesRead;
  }
  tail.copy(body, head.length + payload.size);
  const item = await driveJson<DriveRemoteItem>(`${driveApiBase()}/upload/drive/v3/files?uploadType=multipart&fields=${ITEM_FIELDS}`, {
    method: "POST",
    headers: { "content-type": `multipart/related; boundary=${boundary}` },
    body,
    signal: options.signal,
  });
  options.onProgress?.(payload.size, payload.size);
  return item;
}

/**
 * Uploads one media file to Google Drive: a small one in a single request, a larger one in chunks from disk, continuing
 * an earlier session where Google left off.
 * Hard-refuses `archive.sqlite3` and any non-media file. Never modifies or deletes local or Drive files.
 */
export async function uploadDriveFile(options: UploadDriveFileOptions): Promise<DriveRemoteItem> {
  if (!isDriveSyncableFile(options.name) || !isDriveSyncableFile(basename(options.filePath))) {
    throw new Error(`Refusing to upload non-media file "${options.name}" to Google Drive.`);
  }

  const { sessionUri, signal } = options;
  let payload = payloadOf(options, Boolean(sessionUri));
  const resumed = sessionUri ? await queryUploadSession(sessionUri, payload.size, signal) : null;
  if (resumed?.item) return resumed.item;
  if (sessionUri && !resumed) {
    await options.onSession?.(null);
    // A new session never reuses the old one's salt.
    payload = payloadOf(options, false);
  }

  // Opened first, so a file that is gone by now never opens a session.
  const handle = await open(options.filePath, "r");
  try {
    if (!resumed && payload.size <= SINGLE_REQUEST_BYTES) return await sendWhole(options, payload, handle);
    const uri = resumed && sessionUri ? sessionUri : await openUploadSession(options, payload);
    const offset = resumed?.offset ?? 0;
    if (offset > 0) options.onProgress?.(offset, payload.size);
    return await sendChunks(options, payload, uri, handle, offset);
  } finally {
    await handle.close();
  }
}

const mediaUrl = (fileId: string) => fileUrl(fileId, "alt=media");

/** Downloads an exact byte range of a Drive file (`Range: bytes=start-end`) for instant seeking and chunk caching. */
export async function downloadDriveRange(fileId: string, start: number, end: number, signal?: AbortSignal): Promise<Buffer> {
  const res = await driveFetch(mediaUrl(fileId), { headers: { range: `bytes=${start}-${end}` }, signal });
  if (res.status !== 206 && res.status !== 200) throw await classifyFailure(res);
  const bytes = Buffer.from(await res.arrayBuffer());
  // A proxy or server that ignored Range sent the whole file.
  return res.status === 200 ? bytes.subarray(start, end + 1) : bytes;
}

/**
 * Streams a complete Drive file directly to disk via a temp file + atomic rename. `through` turns the bytes into what
 * should be stored; if it fails, nothing is kept.
 */
export async function downloadDriveToFile(fileId: string, destPath: string, through?: Transform, signal?: AbortSignal): Promise<void> {
  const res = await driveFetch(mediaUrl(fileId), { signal });
  if (!res.ok) throw await classifyFailure(res);
  const temp = tempNameFor(destPath);
  try {
    const source = res.body
      ? Readable.fromWeb(res.body as unknown as NodeWebReadableStream)
      : Readable.from([Buffer.from(await res.arrayBuffer())]);
    if (through) await pipeline(source, through, createWriteStream(temp));
    else await pipeline(source, createWriteStream(temp));
    await replaceFile(temp, destPath);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** True only for Google's own thumbnail hosts or the configured Drive API origin (used by tests). */
export function isAllowedDriveThumbnailUrl(thumbnailLink: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(thumbnailLink);
  } catch {
    return false;
  }
  const api = new URL(driveApiBase());
  if (parsed.origin === api.origin) return true;
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
  return host.endsWith(".googleusercontent.com") || host.endsWith(".googleapis.com");
}

/** Fetches a Drive thumbnail link with the user's Bearer token (returns null on failure or disallowed host). */
export async function fetchDriveThumbnail(thumbnailLink: string, signal?: AbortSignal): Promise<Buffer | null> {
  let current = thumbnailLink;
  try {
    for (let hops = 0; hops < 4; hops += 1) {
      if (!isAllowedDriveThumbnailUrl(current)) return null;
      // A link of another host, which can refuse one that has run out. Never follow redirects to unvalidated hosts.
      const res = await driveFetch(current, { signal, redirect: "manual" }, { decidesSignIn: false });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const location = res.headers.get("location");
        if (!location) return null;
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    }
    return null;
  } catch {
    return null;
  }
}
