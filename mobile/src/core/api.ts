import { FAVORITE_BATCH } from "@/lib/gallery";
import { NO_PHONE_ACCESS, PHONE_DELETE_BATCH } from "@/lib/mobile-actions";
import type { PhoneAccess, PhoneActionResult } from "@/lib/mobile-actions";
import { offlineFileUrl, offlineRelPath, offlineThumbUrl } from "@/lib/offline";
import type { OfflineIndexFile, OfflineIndexResponse, OfflinePlanEntry, OfflinePlanResponse } from "@/lib/offline";
import { applyIndex } from "./listing";
import type { Listing } from "./listing";
import { parsePairingLink } from "./pairing-link";

/** A PC that is off never refuses the connection, it just never answers. */
export const REACH_TIMEOUT_MS = 3000;
const PAIR_TIMEOUT_MS = 8000;
/** A cold scan of a big library takes the PC a while, and the answer runs to several megabytes. */
const INDEX_TIMEOUT_MS = 60_000;
/** The PC moves files to the Recycle Bin one by one before it answers. */
const DELETE_TIMEOUT_MS = 120_000;
/** The PC refuses a bigger body on `/m/api/act` (16 KB), which long paths reach well before the file limit. */
const ACT_BODY_BYTES = 15_000;
const COOKIE_NAME = "gather_m";

export interface Session {
  baseUrl: string;
  token: string;
}

export type ApiErrorKind = "unreachable" | "unauthorized" | "refused";

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface MediaSource {
  uri: string;
  headers: Record<string, string>;
  /** Names the file and its version but not the PC's address, so the phone's cache survives a new IP. */
  cacheKey: string;
}

const UNREACHABLE = "Can't reach your PC.";

/** Runs a request and reads its body under one deadline. */
export async function request<T>(
  fetchImpl: Fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ApiError("unreachable", UNREACHABLE));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      // The cookie travels as a header we set ourselves, so no cookie jar can add a stale one.
      fetchImpl(url, { ...init, credentials: "omit", signal: controller.signal }).then(read),
      deadline,
    ]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("unreachable", UNREACHABLE);
  } finally {
    clearTimeout(timer);
  }
}

export async function errorFrom(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (response.status === 401) return new ApiError("unauthorized", body?.error ?? "This phone is no longer paired.");
  return new ApiError("refused", body?.error ?? `The PC answered with an error (${response.status}).`);
}

export function authHeaders(session: Session): Record<string, string> {
  return { cookie: `${COOKIE_NAME}=${session.token}` };
}

export async function pair(link: string, fetchImpl: Fetch = fetch): Promise<Session> {
  const parsed = parsePairingLink(link);
  if (!parsed.ok) throw new ApiError("refused", parsed.error);
  return request(
    fetchImpl,
    `${parsed.baseUrl}/m/api/pair`,
    {
      method: "POST",
      // The PC names the paired phone from the user agent.
      headers: { "content-type": "application/json", "user-agent": "grabberX (Android)" },
      body: JSON.stringify({ token: parsed.token }),
    },
    PAIR_TIMEOUT_MS,
    async (response) => {
      if (!response.ok) {
        // A 401 here means the code was wrong or used, not that a session ended.
        const error = await errorFrom(response);
        throw new ApiError("refused", error.message);
      }
      const token = new RegExp(`(?:^|[,;]\\s*)${COOKIE_NAME}=([^;,\\s]+)`).exec(response.headers.get("set-cookie") ?? "")?.[1];
      if (!token) throw new ApiError("refused", "The PC didn't send a session. Make a new code and try again.");
      return { baseUrl: parsed.baseUrl, token };
    },
  );
}

/** Answers within a few seconds whether the PC is there, still knows this phone, and what it lets it do. */
export function fetchAccess(session: Session, fetchImpl: Fetch = fetch): Promise<PhoneAccess> {
  return request(fetchImpl, `${session.baseUrl}/m/api/access`, { headers: authHeaders(session) }, REACH_TIMEOUT_MS, async (response) => {
    if (!response.ok) throw await errorFrom(response);
    const body = (await response.json().catch(() => null)) as { access?: Partial<PhoneAccess> } | null;
    return { ...NO_PHONE_ACCESS, ...body?.access };
  });
}

export function fetchPlan(
  session: Session,
  since: { epoch: string; seq: number } | null,
  fetchImpl: Fetch = fetch,
): Promise<OfflinePlanResponse> {
  const query = since ? `?since=${since.seq}&epoch=${encodeURIComponent(since.epoch)}` : "";
  return request(
    fetchImpl,
    `${session.baseUrl}/m/api/offline/plan${query}`,
    { headers: authHeaders(session) },
    INDEX_TIMEOUT_MS,
    async (response) => {
      if (!response.ok) throw await errorFrom(response);
      return (await response.json()) as OfflinePlanResponse;
    },
  );
}

/** The status and size the PC would answer with for a media URL, without downloading it. */
export function probeMedia(session: Session, url: string, fetchImpl: Fetch = fetch): Promise<{ status: number; bytes: number }> {
  return request(fetchImpl, url, { method: "HEAD", headers: authHeaders(session) }, PAIR_TIMEOUT_MS, async (response) => ({
    status: response.status,
    bytes: Number(response.headers.get("content-length") ?? 0),
  }));
}

export function postJson(session: Session, body: string): RequestInit {
  return { method: "POST", headers: { ...authHeaders(session), "content-type": "application/json" }, body };
}

export async function saveFavorites(
  session: Session,
  account: string,
  keys: readonly string[],
  on: boolean,
  fetchImpl: Fetch = fetch,
): Promise<void> {
  for (let at = 0; at < keys.length; at += FAVORITE_BATCH) {
    await request(
      fetchImpl,
      `${session.baseUrl}/m/api/favorites`,
      postJson(session, JSON.stringify({ account, keys: keys.slice(at, at + FAVORITE_BATCH), on })),
      PAIR_TIMEOUT_MS,
      async (response) => {
        if (!response.ok) throw await errorFrom(response);
      },
    );
  }
}

/** Splits a delete into requests the PC accepts: no more than its file limit, no bigger than its body limit. */
export function deleteBatches(account: string, paths: readonly string[]): string[][] {
  const encoder = new TextEncoder();
  const size = (value: string) => encoder.encode(JSON.stringify(value)).length + 1;
  const base = size(account) + 64;
  const batches: string[][] = [];
  let batch: string[] = [];
  let bytes = base;
  for (const path of paths) {
    const add = size(path);
    if (batch.length > 0 && (batch.length >= PHONE_DELETE_BATCH || bytes + add > ACT_BODY_BYTES)) {
      batches.push(batch);
      batch = [];
      bytes = base;
    }
    batch.push(path);
    bytes += add;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export interface DeleteResult {
  deleted: string[];
  failed: number;
  /** Why it stopped early, when it did. */
  error: string | null;
}

/** Moves files to the PC's Recycle Bin. Reports what went even when a later request fails. */
export async function deleteFiles(
  session: Session,
  account: string,
  paths: readonly string[],
  fetchImpl: Fetch = fetch,
): Promise<DeleteResult> {
  const result: DeleteResult = { deleted: [], failed: 0, error: null };
  let sent = 0;
  for (const batch of deleteBatches(account, paths)) {
    try {
      const answer = await request(
        fetchImpl,
        `${session.baseUrl}/m/api/act`,
        postJson(session, JSON.stringify({ action: "files.delete", account, paths: batch })),
        DELETE_TIMEOUT_MS,
        async (response) => {
          if (!response.ok) throw await errorFrom(response);
          return (await response.json()) as PhoneActionResult;
        },
      );
      if (!answer.ok) throw new ApiError("refused", answer.error);
      result.deleted.push(...(answer.deleted ?? []));
      result.failed += answer.failed?.length ?? 0;
      sent += batch.length;
    } catch (error) {
      result.failed += paths.length - sent;
      result.error = error instanceof Error ? error.message : "That didn't work on the PC. Try again.";
      break;
    }
  }
  return result;
}

export type ListingResult = { kind: "unchanged" } | { kind: "disabled" } | { kind: "listing"; listing: Listing };

export async function fetchListing(session: Session, previous: Listing | null, fetchImpl: Fetch = fetch): Promise<ListingResult> {
  const query = previous ? `?since=${encodeURIComponent(previous.version)}` : "";
  const headers = { ...authHeaders(session), ...(previous ? { "if-none-match": `"${previous.version}"` } : {}) };
  const response = await request(
    fetchImpl,
    `${session.baseUrl}/m/api/offline/index${query}`,
    { headers },
    INDEX_TIMEOUT_MS,
    async (answer): Promise<OfflineIndexResponse | null> => {
      if (answer.status === 304) return null;
      if (!answer.ok) throw await errorFrom(answer);
      return (await answer.json()) as OfflineIndexResponse;
    },
  );
  if (response === null) return { kind: "unchanged" };
  if (!response.enabled) return { kind: "disabled" };
  const listing = applyIndex(previous, response, Date.now());
  // The changes don't add up to what the PC has: ask again for everything.
  if (listing === null) {
    if (previous === null) throw new ApiError("refused", "The PC sent a list this app couldn't read.");
    return fetchListing(session, null, fetchImpl);
  }
  return { kind: "listing", listing };
}

export function logout(session: Session, fetchImpl: Fetch = fetch): Promise<void> {
  return request(
    fetchImpl,
    `${session.baseUrl}/m/api/logout`,
    { method: "POST", headers: { ...authHeaders(session), "content-type": "application/json" }, body: "{}" },
    REACH_TIMEOUT_MS,
    async () => {},
  );
}

type FileRef = Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">;

/** The 480 px thumbnail the PC's grid and the web phone pages show. A video the PC has no poster of yet is a 404. */
export function onlineThumbSource(session: Session, file: FileRef): MediaSource {
  const path = mediaPath(file, { thumb: "480" });
  return { uri: `${session.baseUrl}${path}`, headers: authHeaders(session), cacheKey: `thumb480:${path}` };
}

/** The 320 px thumbnail kept for offline use. The PC makes a video's poster when asked. */
export function offlineThumbSource(session: Session, file: FileRef): MediaSource {
  const path = offlineThumbUrl(file.account, file.folder, file.filename, file.v);
  return { uri: `${session.baseUrl}${path}`, headers: authHeaders(session), cacheKey: `thumb:${path}` };
}

export function originalSource(session: Session, file: FileRef): MediaSource {
  const path = mediaPath(file);
  return { uri: `${session.baseUrl}${path}`, headers: authHeaders(session), cacheKey: `file:${path}` };
}

/**
 * Where a file's thumbnail can come from, best first; each is tried when the one before it fails. `saved` is the copy
 * on the phone. With the PC there, its sharper thumbnail comes first. Away, the saved one does, and the PC's URL
 * still finds what the image cache kept from when it was there.
 */
export function thumbSources(
  session: Session,
  file: FileRef & Pick<OfflineIndexFile, "kind">,
  saved: string | null,
  away: boolean,
): (MediaSource | { uri: string })[] {
  const kept = saved ? [{ uri: saved }] : [];
  const sharp = onlineThumbSource(session, file);
  if (away) return [...kept, sharp, offlineThumbSource(session, file)];
  return [sharp, ...kept, file.kind === "video" ? offlineThumbSource(session, file) : originalSource(session, file)];
}

function mediaPath(file: FileRef, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ account: file.account, path: offlineRelPath(file.folder, file.filename), ...extra, v: file.v });
  return `/api/media?${query.toString()}`;
}

export function copySource(session: Session, entry: Pick<OfflinePlanEntry, "account" | "path" | "v">): MediaSource {
  const path = offlineFileUrl(entry.account, "", entry.path, entry.v);
  return { uri: `${session.baseUrl}${path}`, headers: authHeaders(session), cacheKey: `copy:${path}` };
}
