/** Everything the phone asks the PC, and everything it asks it to do. */
import type { CaptionRow } from "@grabberx/shared/lib/phone-captions";
import type { KnownAccount } from "@grabberx/shared/lib/set-account";
import { z } from "zod";
import { parsePcLimits } from "@grabberx/shared/lib/at-once";
import type { PhoneDrive } from "@grabberx/shared/lib/drive";
import { phoneDriveGrantSchema } from "@grabberx/shared/lib/drive-remote";
import type { PhoneDriveGrant } from "@grabberx/shared/lib/drive-remote";
import type { DuplicateScan } from "@grabberx/shared/lib/duplicates";
import { FAVORITE_BATCH } from "@grabberx/shared/lib/gallery";
import { NO_PHONE_ACCESS, PHONE_DELETE_BATCH, PHONE_KNOWS, PHONE_KNOWS_HEADER } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAccess, PhoneAction, PhoneActionResult } from "@grabberx/shared/lib/mobile-actions";
import { LSFG4_OLD_PC } from "@grabberx/shared/lib/lsfg";
import type { LsfgVersion } from "@grabberx/shared/lib/lsfg";
import { RIFE_OLD_PC } from "@grabberx/shared/lib/rife";
import type { MobileDownloadsResponse, MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import { KEPT_COPY_HEADER, KEPT_COPY_STATES, keptCopyUrl, offlineRelPath, offlineThumbUrl } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile, OfflineIndexResponse, OfflineQuality } from "@grabberx/shared/lib/offline";
import type { PhoneSmoothAsk, PhoneSmoothInfo } from "@grabberx/shared/lib/phone-smooth";
import type { OwnFileAnswer } from "@grabberx/shared/lib/own-upload";
import type { QueuedAnswer, QueuedChange, QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { readPostMetadata } from "@grabberx/shared/lib/post-metadata";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import type { SplitPlan } from "@grabberx/shared/lib/site-split";
import type { SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
import { pcStorageSchema } from "@grabberx/shared/lib/storage";
import type { PcStorage } from "@grabberx/shared/lib/storage";
import { updateCheckStateSchema } from "@grabberx/shared/lib/update-check";
import type { UpdateCheckState } from "@grabberx/shared/lib/update-check";
import { ACCOUNT_HEALTHS } from "@grabberx/shared/lib/account-health";
import { CONTENT, SITE_IDS, STORY_UPDATES } from "@grabberx/shared/lib/spec";
import type { AccountHealth, AccountHint, JobSpec, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import { MEDIA } from "@grabberx/shared/lib/update-take";
import type { AccountTake } from "@grabberx/shared/lib/update-take";
import { driveCopyOf } from "./drive-files";
import { bookOf, captionParts } from "./captions";
import type { CaptionBook } from "./captions";
import type { CopyProbe } from "./keep-engine";
import { applyIndex } from "./listing";
import type { Listing } from "./listing";
import type { FoundPosts } from "./post-search";
import { similarSchema } from "@grabberx/shared/lib/similar";
import type { SimilarAnswer, SimilarProgress } from "@grabberx/shared/lib/similar";
import { captionFillSchema } from "@grabberx/shared/lib/caption-fill";
import type { CaptionFill } from "@grabberx/shared/lib/caption-fill";
import { parseNewAccounts } from "./new-posts";
import type { NewAccount } from "./new-posts";
import { phoneCopyOf } from "./phone-files";

/** A PC that is off never refuses the connection, it just never answers. */
export const REACH_TIMEOUT_MS = 3000;
const SHORT_TIMEOUT_MS = 8000;
/** The PC reads every run record, and the first time after a start takes it a moment. */
const RECORDS_TIMEOUT_MS = 20_000;
/** A cold scan of a big library takes a while, and so does starting a run that has to look at the disk. */
const LONG_TIMEOUT_MS = 60_000;
/** The PC moves files to the Recycle Bin one by one before it answers. */
const DELETE_TIMEOUT_MS = 120_000;
/** The PC refuses a bigger body on `/m/api/act` (16 KB), which long paths reach well before the file limit. */
export const ACT_BODY_BYTES = 15_000;
/** A part over a slow line, and the PC putting a big file in its place after the last one. */
const PART_TIMEOUT_MS = 120_000;
const COOKIE_NAME = "gather_m";
const UNREACHABLE = "Can't reach your PC.";
const UNREADABLE = "This version of grabberX on the PC sent something this app couldn't read.";

export interface Session {
  baseUrl: string;
  token: string;
  /**
   * SHA-256 of the PC's root public key, from the pairing code (ADR-18): HTTPS to the PC is trusted only with it.
   * Absent for a session from before the app paired over HTTPS, which asks to pair again, or for a Tailscale Serve
   * address, whose certificate the phone trusts anyway.
   */
  pin?: string;
}

/** A session from before the app paired over HTTPS: it talks plain HTTP and gets no Google Drive access (ADR-18). */
export const needsSecurePairing = (session: Session | null): boolean => session !== null && !session.baseUrl.startsWith("https://");

export class ApiError extends Error {
  constructor(
    readonly kind: "unreachable" | "unauthorized" | "refused",
    message: string,
    /** The PC's status code, when it answered with one. */
    readonly status?: number,
    /** The field of a form that is why, when the PC names one. */
    readonly field?: string,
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

/** Runs a request and reads its body under one deadline. `stop` ends it early, as one that wasn't answered. */
export async function request<T>(fetchImpl: Fetch, url: string, init: RequestInit, timeoutMs: number, read: (response: Response) => Promise<T>, stop?: AbortSignal) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let end = () => {};
  const deadline = new Promise<never>((_, reject) => {
    end = () => {
      controller.abort();
      reject(new ApiError("unreachable", UNREACHABLE));
    };
    timer = setTimeout(end, timeoutMs);
    if (stop?.aborted) end();
    else stop?.addEventListener("abort", end);
  });
  try {
    // The cookie travels as a header we set ourselves, so no cookie jar can add a stale one.
    return await Promise.race([fetchImpl(url, { ...init, credentials: "omit", signal: controller.signal }).then(read), deadline]);
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError("unreachable", UNREACHABLE);
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener("abort", end);
  }
}

export async function errorFrom(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as { error?: string; field?: string } | null;
  if (response.status === 401) return new ApiError("unauthorized", body?.error ?? "This phone is no longer paired.");
  return new ApiError("refused", body?.error ?? `The PC answered with an error (${response.status}).`, response.status, body?.field);
}

export const authHeaders = (session: Session): Record<string, string> => ({ cookie: `${COOKIE_NAME}=${session.token}`, [PHONE_KNOWS_HEADER]: PHONE_KNOWS.join(",") });

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) throw await errorFrom(response);
  return (await response.json()) as T;
}

function get<T>(session: Session, path: string, timeoutMs: number, fetchImpl: Fetch): Promise<T> {
  return request(fetchImpl, `${session.baseUrl}${path}`, { headers: authHeaders(session) }, timeoutMs, (response) => json<T>(response));
}

function post<T>(session: Session, path: string, body: unknown, timeoutMs: number, fetchImpl: Fetch): Promise<T> {
  const init = { method: "POST", headers: { ...authHeaders(session), "content-type": "application/json" }, body: JSON.stringify(body) };
  return request(fetchImpl, `${session.baseUrl}${path}`, init, timeoutMs, (response) => json<T>(response));
}

const PAIRING_LINK = /^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d{1,5})?\/m\/pair\/?#([^\s#]+)$/i;
const PAIRING_TOKEN = /^[a-z2-7]{26}$/;
const PAIRING_PIN = /^[A-Za-z0-9_-]{43}$/;
const NOT_A_LINK = "That isn't a grabberX pairing link. In grabberX on the PC, open Settings, then Phones, then Pair a phone.";
const OLD_PC = "That code is from an older grabberX on the PC. Update grabberX on the PC, then make a new code.";

/** Whether the text is shaped like a pairing link at all, so the camera can tell a grabberX code from any other. */
export const looksLikePairingLink = (text: string): boolean => PAIRING_LINK.test(text.trim());

/**
 * `https://<ip>:<port>/m/pair#<token>.<pin>`: the one-time code, then the pin of the PC's root (ADR-18), which makes the
 * phone trust that PC's certificates and no one else's. A Tailscale Serve address (`https://<name>.ts.net`) has a
 * certificate Android trusts already, so it needs no pin. A plain `http://` code comes from a PC from before.
 */
export function parsePairingLink(text: string): { ok: true; baseUrl: string; token: string; pin: string | null } | { ok: false; error: string } {
  const match = PAIRING_LINK.exec(text.trim());
  if (!match) return { ok: false, error: NOT_A_LINK };
  const [code = "", pin = null, ...rest] = match[4]!.split(".");
  const token = code.toLowerCase();
  if (!PAIRING_TOKEN.test(token) || rest.length > 0 || (pin !== null && !PAIRING_PIN.test(pin))) return { ok: false, error: NOT_A_LINK };
  const scheme = match[1]!.toLowerCase();
  const host = match[2]!.toLowerCase();
  const port = match[3] ?? "";
  const tailscaleServe = host.endsWith(".ts.net") && port === "";
  if (scheme !== "https" || (pin === null && !tailscaleServe)) return { ok: false, error: OLD_PC };
  return { ok: true, baseUrl: `https://${host}${port}`, token, pin };
}

/**
 * `appName` is what this app calls itself, so a PC with grabberX and grabberX Beta paired can tell them apart.
 * `driveKey` is this phone's Drive public key: the PC seals Google Drive access to it and to no other key.
 * The caller has the pin trusted before this runs (setTrustedPcs).
 */
export async function pair(link: string, fetchImpl: Fetch = fetch, appName = "grabberX", driveKey: string | null = null): Promise<Session> {
  const parsed = parsePairingLink(link);
  if (!parsed.ok) throw new ApiError("refused", parsed.error);
  // The PC names the paired phone from the user agent.
  const headers = { "content-type": "application/json", "user-agent": `${appName} (Android)` };
  const init = { method: "POST", headers, body: JSON.stringify({ token: parsed.token, ...(driveKey ? { driveKey } : {}) }) };
  return request(fetchImpl, `${parsed.baseUrl}/m/api/pair`, init, SHORT_TIMEOUT_MS, async (response) => {
    // A 401 here means the code was wrong or used, not that a session ended.
    if (!response.ok) throw new ApiError("refused", (await errorFrom(response)).message);
    const token = new RegExp(`(?:^|[,;]\\s*)${COOKIE_NAME}=([^;,\\s]+)`).exec(response.headers.get("set-cookie") ?? "")?.[1];
    if (!token) throw new ApiError("refused", "The PC didn't send a session. Make a new code and try again.");
    return { baseUrl: parsed.baseUrl, token, ...(parsed.pin ? { pin: parsed.pin } : {}) };
  });
}

/** Answers within a few seconds whether the PC is there, still knows this phone, and what it lets it do. */
export async function fetchAccess(session: Session, fetchImpl: Fetch = fetch): Promise<PhoneAccess> {
  return request(fetchImpl, `${session.baseUrl}/m/api/access`, { headers: authHeaders(session) }, REACH_TIMEOUT_MS, async (response) => {
    if (!response.ok) throw await errorFrom(response);
    const body = (await response.json().catch(() => null)) as { access?: unknown; limits?: unknown; knows?: unknown } | null;
    // Something else answering at the PC's address (a hotel's sign-in page, say) is no PC: it must not take away what
    // the PC allowed, Google Drive above all, so it counts as the PC being out of reach.
    if (typeof body?.access !== "object" || body.access === null) throw new ApiError("unreachable", UNREACHABLE);
    const knows = Array.isArray(body.knows) ? body.knows : [];
    return {
      ...NO_PHONE_ACCESS,
      ...(body.access as Partial<PhoneAccess>),
      limits: parsePcLimits(body.limits),
      ...("canAddFiles" in body.access ? {} : { tooOldToAdd: true }),
      ...(PHONE_KNOWS.every((word) => knows.includes(word)) ? {} : { tooOldForStories: true }),
    };
  });
}

/**
 * `fetchAccess` with a second look before the PC counts as gone. A connection from before the PC slept or the phone
 * changed networks swallows a request without a word, so `renew` lets go of it. The second look is only for a PC that
 * answered a moment ago (`answered`): away from it, it would only take longer to say so.
 */
export async function reachPc(session: Session, renew: () => Promise<void>, answered: boolean, fetchImpl: Fetch = fetch): Promise<PhoneAccess> {
  try {
    return await fetchAccess(session, fetchImpl);
  } catch (error) {
    if (!(error instanceof ApiError) || error.kind !== "unreachable") throw error;
    await renew();
    if (!answered) throw error;
    return fetchAccess(session, fetchImpl);
  }
}

export function logout(session: Session, fetchImpl: Fetch = fetch): Promise<unknown> {
  return post(session, "/m/api/logout", {}, REACH_TIMEOUT_MS, fetchImpl);
}

/** The status the PC would answer with for a media URL, without downloading it. */
export function probeMedia(session: Session, url: string, fetchImpl: Fetch = fetch): Promise<{ status: number }> {
  return request(fetchImpl, url, { method: "HEAD", headers: authHeaders(session) }, SHORT_TIMEOUT_MS, async ({ status }) => ({ status }));
}

/** Whether the PC has a smaller copy of a file ready, and its size. Asking makes the PC start on it. */
export function probeKeptCopy(session: Session, url: string, fetchImpl: Fetch = fetch): Promise<CopyProbe> {
  return request(fetchImpl, url, { method: "HEAD", headers: authHeaders(session) }, SHORT_TIMEOUT_MS, async (response) => {
    const said = response.headers.get(KEPT_COPY_HEADER);
    const seconds = Number(response.headers.get("retry-after") ?? 0);
    return {
      // A word this app doesn't know still comes from a PC that has the route.
      state: KEPT_COPY_STATES.find((state) => state === said) ?? (said ? "missing" : null),
      bytes: Number(response.headers.get("content-length") ?? 0),
      status: response.status,
      retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0,
    };
  });
}

/** `onSaved` hears of each batch the PC took, so a later one that fails doesn't undo those. */
export async function saveFavorites(
  session: Session,
  account: string,
  keys: readonly string[],
  on: boolean,
  fetchImpl: Fetch = fetch,
  onSaved?: (keys: readonly string[]) => void,
): Promise<void> {
  for (let at = 0; at < keys.length; at += FAVORITE_BATCH) {
    const batch = keys.slice(at, at + FAVORITE_BATCH);
    await post(session, "/m/api/favorites", { account, keys: batch, on }, SHORT_TIMEOUT_MS, fetchImpl);
    onSaved?.(batch);
  }
}

/** Splits a delete into requests the PC accepts: no more than its file limit, no bigger than its body limit. */
export function deleteBatches(account: string, paths: readonly string[]): string[][] {
  const encoder = new TextEncoder();
  const size = (value: string) => encoder.encode(JSON.stringify(value)).length + 1;
  const base = size(account) + 64;
  const batches: string[][] = [];
  let bytes = base;
  for (const path of paths) {
    const add = size(path);
    const batch = batches[batches.length - 1];
    if (!batch || batch.length >= PHONE_DELETE_BATCH || bytes + add > ACT_BODY_BYTES) {
      batches.push([path]);
      bytes = base + add;
    } else {
      batch.push(path);
      bytes += add;
    }
  }
  return batches;
}

/**
 * Moves files to the PC's Recycle Bin. Reports what went even when a later request fails; `error` says why it stopped.
 * `unsure` are the paths of a request the PC didn't answer in time: it may have moved them all the same.
 */
export async function deleteFiles(session: Session, account: string, paths: readonly string[], fetchImpl: Fetch = fetch) {
  const result = { deleted: [] as string[], failed: 0, unsure: [] as string[], error: null as string | null, folderRemoved: false };
  let sent = 0;
  for (const batch of deleteBatches(account, paths)) {
    try {
      const body = { action: "files.delete", account, paths: batch };
      const answer = await post<PhoneActionResult>(session, "/m/api/act", body, DELETE_TIMEOUT_MS, fetchImpl);
      if (!answer.ok) throw new ApiError("refused", answer.error);
      result.deleted.push(...(answer.deleted ?? []));
      result.folderRemoved ||= answer.folderRemoved === true;
      result.failed += answer.failed?.length ?? 0;
      sent += batch.length;
    } catch (error) {
      if (error instanceof ApiError && error.kind === "unreachable") {
        result.unsure.push(...batch);
        sent += batch.length;
      }
      result.failed += paths.length - sent;
      result.error = error instanceof Error ? error.message : "That didn't work on the PC. Try again.";
      break;
    }
  }
  return result;
}

/**
 * Undo after a delete: brings files back from the PC's Recycle Bin, in the same batches as the delete. Reports what
 * came back even when a later request fails.
 */
export async function restoreFiles(session: Session, account: string, paths: readonly string[], fetchImpl: Fetch = fetch) {
  const result = { restored: [] as string[], failed: 0, error: null as string | null };
  let sent = 0;
  for (const batch of deleteBatches(account, paths)) {
    try {
      const body = { action: "files.restore", account, paths: batch };
      const answer = await post<PhoneActionResult>(session, "/m/api/act", body, DELETE_TIMEOUT_MS, fetchImpl);
      if (!answer.ok) throw new ApiError("refused", answer.error);
      result.restored.push(...(answer.restored ?? []));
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

export async function fetchListing(session: Session, previous: Listing | null, fetchImpl: Fetch = fetch, stop?: AbortSignal): Promise<ListingResult> {
  const query = previous ? `?since=${encodeURIComponent(previous.version)}` : "";
  const headers = { ...authHeaders(session), ...(previous ? { "if-none-match": `"${previous.version}"` } : {}) };
  const url = `${session.baseUrl}/m/api/offline/index${query}`;
  const response = await request(fetchImpl, url, { headers }, LONG_TIMEOUT_MS, async (answer) =>
    answer.status === 304 ? null : json<OfflineIndexResponse>(answer),
  stop);
  if (response === null) return { kind: "unchanged" };
  // Only a PC before 1.1.41 lists nothing while offline copies are off; a newer one lists the library either way.
  if (!response.enabled && response.version === "disabled") return { kind: "disabled" };
  const listing = applyIndex(previous, response, Date.now());
  if (listing) return { kind: "listing", listing };
  if (previous === null) throw new ApiError("refused", "The PC sent a list this app couldn't read.");
  // The changes don't add up to what the PC has: ask again for everything.
  return fetchListing(session, null, fetchImpl, stop);
}

/** The newest runs, and whether this phone may start one. */
export async function fetchDownloads(session: Session, fetchImpl: Fetch = fetch): Promise<MobileDownloadsResponse> {
  const body = await get<MobileDownloadsResponse>(session, "/m/api/downloads", SHORT_TIMEOUT_MS, fetchImpl);
  return { ok: true, canDownload: body.canDownload === true, runs: Array.isArray(body.runs) ? body.runs : [] };
}

export async function fetchHint(session: Session, query: { site: SiteId; account: string; folder?: string }, fetchImpl: Fetch = fetch) {
  const params = new URLSearchParams({ site: query.site, account: query.account });
  if (query.folder) params.set("folder", query.folder);
  const body = await get<{ hint?: AccountHint }>(session, `/m/api/downloads/hint?${params.toString()}`, SHORT_TIMEOUT_MS, fetchImpl);
  if (!body.hint) throw new ApiError("refused", UNREADABLE);
  return body.hint;
}

export async function startRun(session: Session, spec: JobSpec, fetchImpl: Fetch = fetch): Promise<{ runId: string }> {
  type Answer = { ok?: boolean; runId?: string; error?: string };
  const body = await post<Answer>(session, "/m/api/downloads", { mode: "run", spec }, LONG_TIMEOUT_MS, fetchImpl);
  if (!body.ok || !body.runId) throw new ApiError("refused", body.error ?? "The download couldn't be started.");
  return { runId: body.runId };
}

/** Stops a run this phone started; needs only "Can start downloads". */
export async function stopOwnRun(session: Session, runId: string, fetchImpl: Fetch = fetch): Promise<void> {
  const body = await post<{ ok?: boolean; error?: string }>(session, "/m/api/downloads/stop", { runId }, LONG_TIMEOUT_MS, fetchImpl);
  if (!body.ok) throw new ApiError("refused", body.error ?? "The run couldn't be stopped.");
}

export type ActionDone = Extract<PhoneActionResult, { ok: true }>;

/** Asks the PC to change something. Rejects with the PC's own reason when it won't. */
export async function act(session: Session, action: PhoneAction, fetchImpl: Fetch = fetch): Promise<ActionDone> {
  const body = await post<PhoneActionResult>(session, "/m/api/act", action, LONG_TIMEOUT_MS, fetchImpl);
  if (!body.ok) throw new ApiError("refused", body.error);
  return body;
}

/**
 * Tells the PC of a change that waited for it (ADR-60). Null from a PC too old to know of them. What this phone may not do,
 * or the PC can't read, is an answer too: asking again wouldn't change it.
 */
export async function sendChange(session: Session, id: string, change: QueuedChange, fetchImpl: Fetch = fetch): Promise<QueuedOutcome | null> {
  try {
    return (await post<QueuedAnswer>(session, "/m/api/phone/change", { id, change }, DELETE_TIMEOUT_MS, fetchImpl)).outcome;
  } catch (error) {
    if (!(error instanceof ApiError) || error.kind !== "refused") throw error;
    if (error.status === 404 || error.status === 405) return null;
    if (error.status === 400 || error.status === 403) return { state: "no", why: error.message };
    throw error;
  }
}

/**
 * Sends one part of a file of the phone's own (ADR-45). Null when the PC didn't answer, or something else did at its
 * address: whether the part arrived is what the next answer says.
 */
export async function sendOwnPart(session: Session, query: string, body: Uint8Array<ArrayBuffer>, stop: AbortSignal, fetchImpl: Fetch = fetch): Promise<OwnFileAnswer | null> {
  const init = { method: "POST", headers: { ...authHeaders(session), "content-type": "application/octet-stream" }, body };
  try {
    return await request(
      fetchImpl,
      `${session.baseUrl}/m/api/own/file?${query}`,
      init,
      PART_TIMEOUT_MS,
      async (response) => {
        const answer = (await response.json().catch(() => null)) as OwnFileAnswer | null;
        if (response.ok) return answer?.ok ? answer : null;
        const error = answer && !answer.ok && answer.error ? answer.error : `The PC answered with an error (${response.status}).`;
        // 503: it can't read which phones are paired just now.
        return { ok: false, status: response.status, error, ...(response.status === 503 || (answer && !answer.ok && answer.busy) ? { busy: true } : {}) };
      },
      stop,
    );
  } catch {
    return null;
  }
}

/**
 * Asks the PC for this phone's Google Drive access, sealed to `publicKey`. `held` names the one it has. `refused` is the
 * PC's reason for giving none, after which the phone must not keep an earlier one; anything else throws.
 */
export async function fetchDriveGrant(
  session: Session,
  publicKey: string,
  held: string | null,
  fetchImpl: Fetch = fetch,
): Promise<PhoneDriveGrant | { refused: string }> {
  const init = { method: "POST", headers: { ...authHeaders(session), "content-type": "application/json" }, body: JSON.stringify({ publicKey, held }) };
  return request(fetchImpl, `${session.baseUrl}/m/api/drive/access`, init, SHORT_TIMEOUT_MS, async (response) => {
    if (response.status === 403 || response.status === 409) return { refused: (await errorFrom(response)).message };
    if (!response.ok) throw await errorFrom(response);
    const grant = readable(phoneDriveGrantSchema, await response.json().catch(() => null));
    return grant.id === null ? { refused: "Google Drive isn't ready on the PC. Turn on sync and sign in there, in Settings → Drive." } : grant;
  });
}

function readable<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError("refused", UNREADABLE);
  return parsed.data;
}

/** A read an older grabberX on the PC doesn't have: it answers with no JSON, so the callers can fall back. */
function readRecords(session: Session, path: string, fetchImpl: Fetch) {
  const url = `${session.baseUrl}${path}`;
  return request(fetchImpl, url, { headers: authHeaders(session) }, RECORDS_TIMEOUT_MS, async (response) => {
    if (response.status === 401) throw await errorFrom(response);
    return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  });
}

export interface History {
  runs: MobileRunSummary[];
  /** How many the PC has; null when only the newest few could be read. */
  total: number | null;
}

/** Up to 300 runs, or the 20 the status route gives if the PC can't send them. */
export async function fetchHistory(session: Session, fetchImpl: Fetch = fetch): Promise<History> {
  const { body } = await readRecords(session, "/m/api/history", fetchImpl);
  if (Array.isArray(body?.runs) && typeof body.total === "number") return { runs: body.runs as MobileRunSummary[], total: body.total };
  return { runs: (await fetchDownloads(session, fetchImpl)).runs, total: null };
}

export interface RunDetail {
  run: MobileRunSummary;
  outcome: { tone: "info" | "danger"; text: string } | null;
  settings: [string, string][];
  /** Null when the PC didn't say. */
  log: string[] | null;
}

/** Null when the run is no longer in History. */
export async function fetchRun(session: Session, id: string, fetchImpl: Fetch = fetch): Promise<RunDetail | null> {
  const { status, body } = await readRecords(session, `/m/api/history/${encodeURIComponent(id)}`, fetchImpl);
  if (status === 404 && body) return null;
  if (body?.run && Array.isArray(body.settings) && Array.isArray(body.log)) return body as unknown as RunDetail;
  const run = (await fetchDownloads(session, fetchImpl)).runs.find((item) => item.id === id);
  if (!run) throw new ApiError("refused", UNREADABLE);
  const tone = run.status === "failed" ? "danger" : "info";
  return { run, outcome: run.errorMessage ? { tone, text: run.errorMessage } : null, settings: [], log: null };
}

/** Also for the copy that stays on the phone. */
export const settingsSchema = z.object({
  settings: z.object({
    cookies: z.object({ browser: z.enum(["firefox", "chrome", "edge", "none"]), profile: z.string().optional() }),
    defaultMedia: z.enum(["images", "videos", "all"]),
    historyRetention: z.number(),
    concurrency: z.number(),
    schedule: z.object({
      enabled: z.boolean(),
      frequency: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("daily"), time: z.string() }),
        z.object({ kind: z.literal("everyHours"), hours: z.number() }),
      ]),
    }),
    // Missing from a PC that predates deleting folders.
    removeEmptyAccounts: z.boolean().optional(),
    // Missing from a PC that predates stories.
    storyUpdates: z.enum(STORY_UPDATES).optional().catch(undefined),
    // Missing from a PC that predates saved captions.
    saveCaptions: z.boolean().optional(),
  }),
  // Missing from a PC that predates Google Drive on phones.
  drive: z
    .object({
      enabled: z.boolean(),
      signedIn: z.boolean(),
      email: z.string().nullable(),
      cacheLimitMB: z.number(),
      uploadConcurrency: z.number().optional(),
      uploadsMax: z.number().optional(),
      paused: z.boolean().optional(),
      sync: z
        .object({
          headline: z.string(),
          detail: z.string().nullable(),
          failed: z.boolean(),
          activity: z.string().nullable(),
          progress: z.object({ done: z.number(), total: z.number(), fraction: z.number() }).nullable(),
          counts: z.object({ onDrive: z.number(), waiting: z.number(), driveOnly: z.number() }),
        })
        .optional(),
      cacheBytes: z.number(),
      headline: z.string(),
      detail: z.string().nullable(),
      accounts: z.array(z.object({ folder: z.string(), selected: z.boolean(), summary: z.string() })),
    })
    .optional(),
});

export type PhoneSettings = Pick<Settings, "cookies" | "defaultMedia" | "historyRetention" | "concurrency" | "schedule"> & Partial<Pick<Settings, "removeEmptyAccounts" | "storyUpdates" | "saveCaptions">>;

export interface PcSettings {
  settings: PhoneSettings;
  drive?: PhoneDrive;
}

export async function fetchSettings(session: Session, fetchImpl: Fetch = fetch): Promise<PcSettings> {
  return readable(settingsSchema, (await readRecords(session, "/m/api/settings", fetchImpl)).body);
}

/** What the PC stores besides the library. Null from a PC too old to say. */
export async function fetchStorage(session: Session, fetchImpl: Fetch = fetch): Promise<PcStorage | null> {
  const { status, body } = await readRecords(session, "/m/api/storage", fetchImpl);
  if (status === 404) return null;
  return readable(pcStorageSchema, body?.storage);
}

const mixedSitesSchema = z.array(z.enum(SITE_IDS)).min(2).optional().catch(undefined);

export interface AccountFacts {
  /** Whether scheduled updates skip this account; null when the PC didn't say. */
  paused: boolean | null;
  /** The sites a folder's files came from when there is more than one, its own first. Absent from an older PC. */
  mixedSites?: SiteId[];
  /** Nothing says which account it is, so it has no updates until the user does. */
  needsAccount?: boolean;
}

export async function fetchAccountFacts(session: Session, folder: string, fetchImpl: Fetch = fetch): Promise<AccountFacts> {
  const { body } = await readRecords(session, `/m/api/account?account=${encodeURIComponent(folder)}`, fetchImpl);
  return { paused: typeof body?.paused === "boolean" ? body.paused : null, mixedSites: mixedSitesSchema.parse(body?.mixedSites), ...(body?.needsAccount === true ? { needsAccount: true } : {}) };
}

const knownAccountSchema = z.object({ site: z.enum(SITE_IDS).optional().catch(undefined), account: z.string().optional(), reused: z.boolean().optional() });

/** What the PC knows of the album's account, for Set account. Null from a PC too old to set one. */
export async function fetchKnownAccount(session: Session, folder: string, fetchImpl: Fetch = fetch): Promise<KnownAccount | null> {
  const { body } = await readRecords(session, `/m/api/account?account=${encodeURIComponent(folder)}&source=1`, fetchImpl);
  const parsed = knownAccountSchema.safeParse(body?.source);
  return parsed.success ? parsed.data : null;
}

const splitPlanSchema: z.ZodType<SplitPlan> = z.object({
  source: z.string(),
  groups: z.array(
    z.object({
      site: z.enum(SITE_IDS),
      folder: z.string(),
      keep: z.boolean(),
      files: z.number(),
      bytes: z.number(),
      archiveEntries: z.number(),
      runs: z.number(),
    }),
  ),
  unclassifiedFiles: z.number(),
  unclassifiedBytes: z.number(),
  onDrive: z.boolean(),
});

/** What splitting this folder by site would do. Rejects with the PC's reason when there is nothing to split. */
export async function fetchSplitPlan(session: Session, folder: string, fetchImpl: Fetch = fetch): Promise<SplitPlan> {
  const body = await get<{ plan?: unknown }>(session, `/m/api/account?account=${encodeURIComponent(folder)}&split=1`, LONG_TIMEOUT_MS, fetchImpl);
  return readable(splitPlanSchema, body.plan);
}

/** Tells the PC that the album was opened, so it looks for its new posts sooner. A PC too old to know this ignores it. */
export async function reportOpened(session: Session, folder: string, fetchImpl: Fetch = fetch): Promise<void> {
  await readRecords(session, `/m/api/account?account=${encodeURIComponent(folder)}&opened=1`, fetchImpl);
}

/** A file's caption, date and post link from the metadata the PC saved beside it; null when there is none. */
export async function fetchPostInfo(session: Session, account: string, path: string, fetchImpl: Fetch = fetch): Promise<PostMetadata | null> {
  const query = new URLSearchParams({ account, path });
  const { body } = await readRecords(session, `/m/api/post?${query.toString()}`, fetchImpl);
  return readPostMetadata(body?.post);
}

export interface AccountState {
  folder: string;
  upToDate: boolean;
  lastRunFailed: boolean;
  lastRunAt?: string;
  paused: boolean;
  /** What is wrong with the account; absent when nothing is, and from an older PC. */
  health?: AccountHealth;
  /** As in `AccountFacts`. */
  mixedSites?: SiteId[];
  needsAccount?: boolean;
}

export const accountStatesSchema = z.array(
  z.object({
    folder: z.string(),
    upToDate: z.boolean(),
    lastRunFailed: z.boolean(),
    lastRunAt: z.string().optional(),
    paused: z.boolean(),
    // A kind a newer PC adds reads as plain "Failed" rather than losing the whole list.
    health: z.enum(ACCOUNT_HEALTHS).optional().catch("failed"),
    mixedSites: mixedSitesSchema,
    needsAccount: z.boolean().optional(),
  }),
);

/** What each account's updates came to. Null from a PC too old to answer for all of them at once. */
export async function fetchAccountStates(session: Session, fetchImpl: Fetch = fetch): Promise<AccountState[] | null> {
  const parsed = accountStatesSchema.safeParse((await readRecords(session, "/m/api/account", fetchImpl)).body?.accounts);
  return parsed.success ? parsed.data : null;
}

const takesSchema = z.array(z.object({ folder: z.string(), site: z.enum(SITE_IDS), content: z.array(z.enum(CONTENT)), media: z.enum(MEDIA), limit: updateLimitSchema.optional() }));

/** What the updates of these accounts get now. Null from a PC too old to change it for one account. */
export async function fetchTakes(session: Session, folders: readonly string[], fetchImpl: Fetch = fetch): Promise<AccountTake[] | null> {
  // The address has a limit; past it the PC answers for all of them.
  const query = folders.length > 40 ? "" : `?${folders.map((folder) => `account=${encodeURIComponent(folder)}`).join("&")}`;
  const parsed = takesSchema.safeParse((await readRecords(session, `/m/api/takes${query}`, fetchImpl)).body?.takes);
  return parsed.success ? parsed.data.filter(({ folder }) => folders.includes(folder)) : null;
}

export interface UpdatesState {
  /** Null from a PC that can't say. */
  accounts: AccountState[] | null;
  /** The PC's Check for updates. Null from a PC too old to share it. */
  check: UpdateCheckState | null;
}

/** `UpdatesState` as it is kept on the phone. */
export const updatesStateSchema: z.ZodType<UpdatesState> = z.object({ accounts: accountStatesSchema.nullable().catch(null), check: updateCheckStateSchema.nullable().catch(null) });

/** What the Updates screen shows: each account's state and the PC's last or running check, in one read. */
export async function fetchUpdates(session: Session, fetchImpl: Fetch = fetch): Promise<UpdatesState> {
  const body = (await readRecords(session, "/m/api/account", fetchImpl)).body;
  const accounts = accountStatesSchema.safeParse(body?.accounts);
  const check = updateCheckStateSchema.safeParse(body?.check);
  return { accounts: accounts.success ? accounts.data : null, check: check.success ? check.data : null };
}

const smoothItemSchema = z.object({
  id: z.string(),
  account: z.string(),
  path: z.string(),
  version: z.string(),
  madeWith: z.string(),
  state: z.enum(["waiting", "processing", "failed", "saved"]),
  progress: z.number(),
  left: z.number().nullable(),
  note: z.string().nullable(),
  bytes: z.number().nullable(),
  addedAt: z.number(),
});

const smoothLibrarySchema = z.object({
  items: z.array(smoothItemSchema),
  usedBytes: z.number(),
  limitBytes: z.number(),
});

/** The smoothed videos the PC keeps and makes. Null from a PC too old to show them to a phone. */
export async function fetchSmoothLibrary(session: Session, fetchImpl: Fetch = fetch): Promise<SmoothLibrary | null> {
  const { status, body } = await readRecords(session, "/m/api/smooth", fetchImpl);
  if (status === 404) return null;
  return readable(smoothLibrarySchema, body?.library);
}

const duplicateFileSchema = z.object({
  id: z.string(),
  account: z.string(),
  path: z.string(),
  kind: z.enum(["image", "video"]),
  size: z.number(),
  addedAt: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
});

export const duplicateScanSchema: z.ZodType<DuplicateScan> = z.union([
  z.object({ state: z.literal("idle") }),
  z.object({ state: z.literal("running"), done: z.number(), total: z.number(), startedAt: z.number() }),
  z.object({
    state: z.literal("done"),
    groups: z.array(z.object({ match: z.enum(["exact", "similar"]), files: z.array(duplicateFileSchema), spare: z.number() })),
    files: z.number(),
    finishedAt: z.number(),
  }),
  z.object({ state: z.literal("failed"), error: z.string() }),
]);

/** The posts nobody has looked at yet, by album. Null from a PC too old to know. */
export async function fetchNewPosts(session: Session, fetchImpl: Fetch = fetch): Promise<NewAccount[] | null> {
  const { status, body } = await readRecords(session, "/m/api/new", fetchImpl);
  return status === 200 ? parseNewAccounts(body?.accounts) : null;
}

/** The posts with these words in their caption. Null from a PC too old to search for a phone. */
export async function fetchFoundPosts(session: Session, query: string, fetchImpl: Fetch = fetch): Promise<FoundPosts | null> {
  const { status, body } = await readRecords(session, `/m/api/search?q=${encodeURIComponent(query)}`, fetchImpl);
  const accounts = status === 200 ? parseNewAccounts(body?.accounts) : null;
  return accounts && { accounts, cut: body?.cut === true, reading: body?.reading === true, noCaptions: body?.noCaptions === true };
}

const captionStampsSchema = z.object({ reading: z.boolean(), accounts: z.array(z.tuple([z.string(), z.string()])) });

/** Which accounts have captions, each with a mark that changes when they do. Null from a PC too old to give them. */
export async function fetchCaptionStamps(session: Session, fetchImpl: Fetch = fetch): Promise<z.infer<typeof captionStampsSchema> | null> {
  const { status, body } = await readRecords(session, "/m/api/phone/captions", fetchImpl);
  return (status === 200 && captionStampsSchema.safeParse(body).data) || null;
}

/** All the PC knows of an account's posts. Null when it couldn't say. */
export async function fetchCaptions(session: Session, account: string, fetchImpl: Fetch = fetch): Promise<CaptionBook | null> {
  const body = await get<{ posts?: unknown }>(session, `/m/api/phone/captions?account=${encodeURIComponent(account)}`, LONG_TIMEOUT_MS, fetchImpl);
  return Array.isArray(body.posts) ? bookOf(body.posts) : null;
}

/** Tells the PC what this phone noted down of an account's posts. False when it won't have it: too old, or without that account. */
export async function sendCaptions(session: Session, account: string, posts: readonly CaptionRow[], fetchImpl: Fetch = fetch): Promise<boolean> {
  try {
    for (const some of captionParts(posts)) await post(session, "/m/api/phone/captions", { account, posts: some }, LONG_TIMEOUT_MS, fetchImpl);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.kind === "refused") return false;
    throw error;
  }
}

/** Which accounts' pictures the PC compared, each with a mark that changes when that does. Null from a PC too old to give them. */
export async function fetchLookStamps(session: Session, fetchImpl: Fetch = fetch): Promise<[string, string][] | null> {
  const { status, body } = await readRecords(session, "/m/api/phone/looks", fetchImpl);
  return (status === 200 && captionStampsSchema.shape.accounts.safeParse(body?.accounts).data) || null;
}

/** Where an account's looks are, for a file to be made of them. */
export const looksSource = (session: Session, account: string) => ({ uri: `${session.baseUrl}/m/api/phone/looks?account=${encodeURIComponent(account)}`, headers: authHeaders(session) });

/** What looks like this file, by the PC's own look at every picture. Null from a PC too old to compare them. */
export async function fetchSimilar(session: Session, account: string, path: string, fetchImpl: Fetch = fetch): Promise<SimilarAnswer | null> {
  const { status, body } = await readRecords(session, `/m/api/similar?${new URLSearchParams({ account, path })}`, fetchImpl);
  return status === 200 ? readable(similarSchema, body?.similar) : null;
}

export async function fetchSimilarProgress(session: Session, fetchImpl: Fetch = fetch): Promise<SimilarProgress | null> {
  const { status, body } = await readRecords(session, "/m/api/similar", fetchImpl);
  return status === 200 ? readable(similarSchema, body?.similar).progress : null;
}

/** How far Get captions is on the PC. Null from a PC too old to have it. */
export async function fetchCaptionFill(session: Session, fetchImpl: Fetch = fetch): Promise<CaptionFill | null> {
  const { status, body } = await readRecords(session, "/m/api/captions", fetchImpl);
  return status === 200 ? readable(captionFillSchema, body?.captions) : null;
}

/** Where the PC's duplicate finder is, and what it found last. Null from a PC too old to show them to a phone. */
export async function fetchDuplicates(session: Session, fetchImpl: Fetch = fetch): Promise<DuplicateScan | null> {
  const { status, body } = await readRecords(session, "/m/api/duplicates", fetchImpl);
  if (status === 404) return null;
  return readable(duplicateScanSchema, body?.scan);
}

export const smoothFileSource = (session: Session, id: string) => ({
  uri: `${session.baseUrl}/m/api/smooth/file?key=${encodeURIComponent(id)}`,
  headers: authHeaders(session),
});

const phoneSmoothInfoSchema = z.union([
  z.object({ ok: z.literal(false), error: z.string() }),
  z.object({ ok: z.literal(true), needed: z.literal(false) }),
  z.object({
    ok: z.literal(true),
    needed: z.literal(true),
    duration: z.number(),
    saved: z.string().nullable(),
  }),
]);

/** What the PC would do to smooth one video for this phone. Null from a PC too old to do it. */
export async function fetchPhoneSmooth(session: Session, ask: PhoneSmoothAsk, speed: number, fetchImpl: Fetch = fetch): Promise<PhoneSmoothInfo | null> {
  const query = new URLSearchParams({ ...ask, speed: String(speed) });
  const { status, body } = await readRecords(session, `/m/api/smooth/info?${query.toString()}`, fetchImpl);
  // A PC that knows the route says why in its answer; an older one has nothing to say.
  if (status === 404 && body === null) return null;
  // A PC from before one of these refuses the method, without saying why.
  if (status === 400 && ask.method === "lsfg4") return { ok: false, error: LSFG4_OLD_PC };
  if (status === 400 && ask.method === "rife4") return { ok: false, error: RIFE_OLD_PC };
  return readable(phoneSmoothInfoSchema, body);
}

/** The smoothed video from `start` seconds on, made as it is read. `turn` keeps two requests for one moment apart. */
export function smoothStreamSource(session: Session, ask: PhoneSmoothAsk, speed: number, start: number, turn: number) {
  const query = new URLSearchParams({ ...ask, speed: String(speed), start: start.toFixed(3), turn: String(turn) });
  return { uri: `${session.baseUrl}/m/api/smooth/stream?${query.toString()}`, headers: authHeaders(session) };
}

/** 3.1 is asked for without a version, which a PC from before LSFG 4 understands too. */
const lsfgPath = (version: LsfgVersion, query: Record<string, string> = {}) => {
  const params = new URLSearchParams({ ...(version === "3.1" ? {} : { version }), ...query }).toString();
  return `/m/api/smooth/lsfg${params ? `?${params}` : ""}`;
};

/** Which LSFG shaders of `version` the PC can give this phone: their name, or why it has none. */
export async function fetchLsfgShaders(session: Session, version: LsfgVersion, fetchImpl: Fetch = fetch): Promise<{ id: string } | { error: string }> {
  const { status, body } = await readRecords(session, lsfgPath(version), fetchImpl);
  if (status === 404 && body === null) return { error: "Update grabberX on your PC to use LSFG." };
  const parsed = z.object({ ok: z.literal(true), id: z.string().regex(/^[0-9a-f]{16}$/), version: z.string().optional() }).safeParse(body);
  if (!parsed.success) return { error: typeof body?.error === "string" ? body.error : UNREADABLE };
  // A PC from before LSFG 4 reads no version and answers with 3.1's.
  if ((parsed.data.version ?? "3.1") !== version) return { error: LSFG4_OLD_PC };
  return { id: parsed.data.id };
}

export const lsfgShadersSource = (session: Session, version: LsfgVersion) => ({ uri: `${session.baseUrl}${lsfgPath(version, { bundle: "1" })}`, headers: authHeaders(session) });

type FileRef = Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">;

const source = (session: Session, path: string, tag: string): MediaSource => ({
  uri: `${session.baseUrl}${path}`,
  headers: authHeaders(session),
  cacheKey: `${tag}:${path}`,
});

function mediaPath(file: FileRef, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ account: file.account, path: offlineRelPath(file.folder, file.filename), ...extra, v: file.v });
  return `/api/media?${query.toString()}`;
}

/** The 480 px thumbnail the PC's grid shows. A video the PC has no poster of yet is a 404. */
export const onlineThumbSource = (session: Session, file: FileRef) => source(session, mediaPath(file, { thumb: "480" }), "thumb480");

/** The 320 px thumbnail saved on the phone. The PC makes a video's poster when asked. */
export const offlineThumbSource = (session: Session, file: FileRef) =>
  source(session, offlineThumbUrl(file.account, file.folder, file.filename, file.v), "thumb");

/** The file itself: this phone's own when it downloaded it, else Google Drive's with the PC out of reach, else the PC's. */
export const originalSource = (session: Session, file: FileRef): MediaSource => {
  const id = `${file.account}/${offlineRelPath(file.folder, file.filename)}`;
  const own = phoneCopyOf(id);
  if (own) return { uri: own.uri, headers: {}, cacheKey: `phone:${id}:${file.v}` };
  const drive = driveCopyOf(id);
  return drive ? { uri: drive.uri, headers: {}, cacheKey: `drive:${id}:${file.v}` } : source(session, mediaPath(file), "file");
};

/** A file in a smaller quality, made by the PC for this phone to keep. */
export const keptCopySource = (session: Session, file: FileRef, quality: OfflineQuality) => ({
  uri: `${session.baseUrl}${keptCopyUrl(file, quality)}`,
  headers: authHeaders(session),
});

/**
 * Where a file's thumbnail can come from, best first; each is tried when the one before it fails. `saved` is the
 * thumbnail on the phone, and `whole` the file itself or its smaller copy there. With the PC there, its sharper thumbnail
 * comes first, over the saved one while it loads. Away, the saved one does, then Google Drive's, the PC's URL still finds what the image cache kept from when it was there. Drive goes before it because an
 * address that doesn't answer takes many seconds to give up.
 *
 * Each place is made only when asked for: a tile uses one, and there are dozens of tiles to a flick.
 */
export function thumbSources(
  session: Session,
  file: FileRef & Pick<OfflineIndexFile, "kind">,
  saved: string | null,
  away: boolean,
  whole: string | null = null,
): (() => MediaSource | { uri: string })[] {
  // This phone's own file needs no PC: its small picture, then the file itself.
  const id = `${file.account}/${offlineRelPath(file.folder, file.filename)}`;
  const own = phoneCopyOf(id);
  const kept = [
    ...(own?.thumb ? [own.thumb] : []),
    ...(own && file.kind === "image" ? [own.uri] : []),
    ...(saved ? [saved] : []),
    ...(whole && file.kind === "image" ? [whole] : []),
  ].map((uri) => () => ({ uri }));
  const sharp = () => onlineThumbSource(session, file);
  const small = () => offlineThumbSource(session, file);
  const drive = away ? driveCopyOf(id) : null;
  // An encrypted copy carries its own preview, which the phone asks for again after a hiccup; fetching the whole file
  // in its place would cost megabytes for one tile.
  const wholeOnDrive = drive && file.kind === "image" && drive.wholeAsThumb ? [drive.uri] : [];
  const remote = drive ? [...(drive.thumb ? [drive.thumb] : []), ...wholeOnDrive].map((uri) => () => ({ uri })) : [];
  if (own || away) return [...kept, ...remote, sharp, small];
  return [sharp, ...kept, file.kind === "video" ? small : () => originalSource(session, file)];
}
