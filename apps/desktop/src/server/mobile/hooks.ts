import "server-only";
import { isPublicUrl } from "@/server/public-url";
import { countOpen } from "@/server/update-priority";
import { resultsOf } from "@/lib/update-check";
import { updateChecker } from "@/server/update-check";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline, Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);
import { PC_LIMITS_NOW } from "@grabberx/shared/lib/at-once";
import { CAPTIONS_BODY_BYTES, phoneCaptionsSchema, readCaptionRow } from "@grabberx/shared/lib/phone-captions";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import { LSFG_VERSIONS, lsfgNotInDll } from "@grabberx/shared/lib/lsfg";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { PHONE_ACT_BODY_BYTES, PHONE_ACTION_PERMISSION, PHONE_KNOWS, phoneActionSchema, phoneForbiddenMessage } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction, PhoneActionResult } from "@grabberx/shared/lib/mobile-actions";
import { KIND_TO_MEDIA, remoteDownloadRequestSchema, remoteStopRequestSchema, summarizeMobileRun } from "@grabberx/shared/lib/mobile-downloads";
import { KEPT_COPY_HEADER, OFFLINE_QUALITIES, offlinePresetId } from "@grabberx/shared/lib/offline";
import type { KeptCopyState } from "@grabberx/shared/lib/offline";
import { OWN_PART_BYTES } from "@grabberx/shared/lib/own-files";
import { phoneSmoothSchema, phoneSmoothSettings, phoneSpeedLimit } from "@grabberx/shared/lib/phone-smooth";
import type { PhoneSmoothAsk, PhoneSmoothInfo } from "@grabberx/shared/lib/phone-smooth";
import { QUEUED_BODY_BYTES, QUEUED_PERMISSION, queuedRequestSchema } from "@grabberx/shared/lib/queued-changes";
import { endMessage } from "@grabberx/shared/lib/run-copy";
import { createDefaultSpec, DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import type { Run, Settings } from "@grabberx/shared/lib/spec";
import { maskSecrets } from "@/lib/mask";
import { compareRunIds } from "@/lib/run-order";
import { settingsRows } from "@/lib/run-settings";
import { enrichLibraryEntry, folderKey, groupRunsByFolder, needsAccount } from "@/lib/update-spec";
import { parseXPostUrl } from "@/lib/x-url";
import { clearDriveCache } from "@/server/drive/cache";
import { applyDriveSettings, phoneDriveView, requestDriveSync } from "@/server/drive/commands";
import { DriveKeysDamagedError } from "@/server/drive/keys";
import { driveGrantFor, parsePhoneKey, phoneKeyText } from "@/server/drive/phone-access";
import { planAccountSplit, splitAccountFolder } from "@/server/account-split";
import { settleFolderSources } from "@/server/folder-site";
import { captionFiller } from "@/server/caption-fill";
import { lookStamps, packedLooks, similarProgress, similarTo } from "@/server/similar";
import { readCaptions, searchPosts } from "@/server/post-search";
import { captionRows, captionStamps, tellCaptions } from "@/server/caption-index";
import { currentDuplicates, forgetDuplicates, startDuplicateScan } from "@/server/duplicates";
import { recycleAccountFiles, restoreAccountFiles } from "@/server/file-commands";
import { isFavoriteKeys, isGalleryAccount } from "@/server/gallery-input";
import { newPostKeys } from "@/server/gallery-media";
import { markAllSeen, markPostsSeen, setFavorites, undoAllSeen } from "@/server/gallery-state";
import { clearHistory, deleteFromHistory, getRunLive, listRunsLive } from "@/server/history";
import { getAccountHint, listAccounts } from "@/server/library";
import { getDriveSettings, isDriveEnabled } from "@/server/drive/settings";
import { askPhone, removeFromDriveSoon } from "@/server/drive/removals";
import { deleteAccountFolder, restoreAccountFolder } from "@/server/account-removal";
import { accountTakes, changeTakes, renameAccountFolder, updateAccountFolder, updateAccountFolders } from "@/server/library-commands";
import { etagOf, MediaPathError, parseRange, resolveMediaPath, statMediaFile } from "@/server/media";
import { mediaAnswer } from "@/server/media-response";
import {
  authorizeSession,
  canDeviceDownload,
  canDeviceFavorite,
  createDevice,
  deviceAccess,
  deviceIdOf,
  DeviceLimitError,
  driveKeyMatch,
  revokeSession,
} from "@/server/mobile/devices";
import {
  DOWNLOAD_FORBIDDEN,
  FAVORITES_FORBIDDEN,
  isSameOriginPost,
  isSecureRequest,
  NOT_PAIRED,
  peerOf,
  readSessionCookie,
  securityHeaders,
  discardRest,
  sendJson as sendAnswer,
  SESSION_COOKIE,
  WRONG_ORIGIN,
} from "@/server/mobile/gateway";
import type { GatewayHooks } from "@/server/mobile/gateway";
import { forOlderPhone, isOlderPhone, newerTargets, olderVersion, plainVersion } from "@/server/mobile/older-phone";
import { consumePairingToken } from "@/server/mobile/pairing";
import { takeInQueued } from "@/server/mobile/queued";
import type { CachedCopy } from "@/server/offline/cache";
import { getCopyMaker } from "@/server/offline/copy-maker";
import { buildOfflineIndex } from "@/server/offline/index";
import { getCopiesLimitMB } from "@/server/offline/settings";
import { getOfflineThumbnail } from "@/server/offline/thumbs";
import { createOwnFolder, discardOwnFolder, dropOwnFile, receiveOwnFile } from "@/server/own-files";
import { prepareRunAgain, retryFailedRuns } from "@/server/run-commands";
import { archiveLines, phoneAccounts, phoneLease, receivePhoneFile, recordPhoneRun } from "@/server/phone-sync";
import { FolderBusyError } from "@/server/folder-claims";
import { runQueue } from "@/server/run-queue";
import { accountHintInput, prepareNewRunSpec } from "@/server/run-request";
import { accountOf, setFolderAccount } from "@/server/set-account";
import { saveAndApplySettings, setAccountPaused } from "@/server/settings-commands";
import { clearCopies, copyPath, findCopy, isCopyKey, removeCopy, touchCopy } from "@/server/smooth/cache";
import { cancelJob, enqueueForPhone } from "@/server/smooth/jobs";
import { postMetadataFor } from "@/server/post-metadata";
import { openLiveSmooth } from "@/server/smooth/live";
import { findLosslessDll, lsfgShaderBundle, lsfgVersions } from "@/server/smooth/lsfg";
import { smoothLibrary } from "@/server/smooth/overview";
import { describeSmooth } from "@/server/smooth/request";
import { screenRateOf, speedOf } from "@/server/smooth/screen";
import { getSmoothSettings } from "@/server/smooth/settings";
import { toolsDirFor } from "@/server/smooth/stream";
import { globalSingleton } from "@/server/singleton";
import { clearStorage, pcStorage, setStorageLimit } from "@/server/storage";
import { gatherHome, getRun, getSettings, isValidRunId, listRuns, readLogTail } from "@/server/store";

const MAX_BODY_BYTES = 1024;
const MAX_DOWNLOAD_BODY_BYTES = 16 * 1024;
// Room for a full batch of FAVORITE_BATCH post keys.
const MAX_FAVORITES_BODY_BYTES = 256 * 1024;
/** A run's record with the end of its log. */
const MAX_PHONE_RUN_BYTES = 512 * 1024;
const COOKIE_MAX_AGE_SECONDS = 365 * 24 * 3600;
const STATUS_RUN_LIMIT = 20;
/** A phone lists this many runs; the rest stay on the PC's History page. */
const PHONE_HISTORY_LIMIT = 300;
/** A phone screen holds far fewer lines than the desktop's 2,000; the full log stays on the PC. */
const PHONE_LOG_LINES = 400;

const INVALID = "That request wasn't valid.";
const TOO_LARGE = "That request was too large.";
const NO_SUCH_RUN = "That run doesn't exist.";
const NO_SUCH_ACCOUNT = "That account doesn't exist.";
/** For a phone app from before the automatic offline copies were removed (ADR-40). */
const COPIES_GONE = "The PC no longer makes offline copies by itself. Update grabberX on this phone.";
const OTHER_DRIVE_KEY = "This phone's Google Drive key changed since it paired. Pair it again from grabberX on the PC.";
const UNBOUND_DRIVE_KEY = "Pair this phone again from grabberX on the PC to use Google Drive away from the PC.";
const PAIR_OVER_HTTPS = "Update grabberX on this phone, then scan a new code from the PC.";

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<unknown>;
type Extra = Record<string, string | string[]>;

const canDeviceUseDrive = (token: string) => deviceAccess(token).canUseDrive;
const isHead = (req: IncomingMessage) => (req.method ?? "GET").toUpperCase() === "HEAD";
const urlOf = (req: IncomingMessage) => new URL(req.url ?? "/", "http://gateway.invalid");
/** The answers that go to a phone app from before TikTok was a site. */
const older = new WeakSet<ServerResponse>();
const sendJson: typeof sendAnswer = (res, status, body, ...rest) => sendAnswer(res, status, older.has(res) ? forOlderPhone(body) : body, ...rest);
const fail = (res: ServerResponse, status: number, error: string, extra: Extra = {}, headOnly = false) =>
  sendJson(res, status, { ok: false, error }, extra, headOnly);
const ifNoneMatchOf = (req: IncomingMessage) => req.headers["if-none-match"];

/** Every handler ends in an answer: whatever one throws becomes a 500 with a plain line. */
function guard(failure: string, handle: Handler) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (isOlderPhone(req)) older.add(res);
    void handle(req, res).catch((error: unknown) => {
      console.error(`grabberX: ${failure}`, error);
      if (res.headersSent) res.destroy();
      else fail(res, 500, failure, {}, isHead(req));
    });
  };
}

/** A handler behind a paired phone's session cookie. */
function paired(handle: (req: IncomingMessage, res: ServerResponse, token: string) => unknown): Handler {
  return async (req, res) => {
    const token = readSessionCookie(req.headers.cookie);
    if (!authorizeSession(token, peerOf(req), isSecureRequest(req)) || !token) return fail(res, 401, NOT_PAIRED, {}, isHead(req));
    await handle(req, res, token);
  };
}

/** A session-protected read that answers JSON. */
function read(handle: (url: URL, token: string) => Promise<{ status?: number; body: object }>): Handler {
  return paired(async (req, res, token) => {
    const { status = 200, body } = await handle(urlOf(req), token);
    sendJson(res, status, body, {}, isHead(req));
  });
}

const ok = <T extends object>(extra?: T) => ({ body: { ok: true as const, ...(extra as T) } });
const refused = (status: number, error: string) => ({ status, body: { ok: false, error } });

/** The whole body, or null when it is too large or was cut off. */
export function readBytes(req: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    const take = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) tooLarge();
      else chunks.push(chunk);
    };
    const gone = () => resolve(null);
    const tooLarge = () => {
      gone();
      req.off("data", take);
      discardRest(req);
    };
    const declared = Number(req.headers["content-length"] ?? 0);
    if (Number.isFinite(declared) && declared > maxBytes) return tooLarge();
    req.on("data", take);
    req.on("end", () => resolve(Buffer.concat(chunks)));
    // A phone that goes away halfway ends neither with "end" nor, always, with "error".
    for (const event of ["error", "aborted", "close"]) req.on(event, gone);
    if (req.destroyed) gone();
  });
}

const readBody = async (req: IncomingMessage, maxBytes: number) => (await readBytes(req, maxBytes))?.toString("utf8") ?? null;

/** The request's JSON, or undefined once a 413 or 400 has been answered. */
async function jsonBody(req: IncomingMessage, res: ServerResponse, maxBytes: number): Promise<{ value: unknown } | undefined> {
  const raw = await readBody(req, maxBytes);
  if (raw === null) return void fail(res, 413, TOO_LARGE);
  try {
    return { value: JSON.parse(raw) as unknown };
  } catch {
    return void fail(res, 400, INVALID);
  }
}

/**
 * A cross-site form cannot send application/json without a preflight, and a browser that does send an Origin
 * must send the one that matches the address it is talking to.
 */
export function isSameSiteJsonPost(headers: IncomingMessage["headers"]): boolean {
  if (!(headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return false;
  return isSameOriginPost(headers);
}

/** A change from a phone: its own origin, a JSON body, a session and, when given, one of its switches. */
function write(
  maxBytes: number,
  handle: (res: ServerResponse, body: unknown, token: string) => Promise<unknown>,
  allowed: (token: string) => boolean = () => true,
  forbidden = "",
): Handler {
  return async (req, res) => {
    if (!isSameOriginPost(req.headers)) return fail(res, 403, WRONG_ORIGIN);
    if (!isSameSiteJsonPost(req.headers)) return fail(res, 400, INVALID);
    await paired(async (_req, _res, token) => {
      if (!allowed(token)) return fail(res, 403, forbidden);
      const body = await jsonBody(req, res, maxBytes);
      if (body) await handle(res, body.value, token);
    })(req, res);
  };
}

// Secure whenever the request came encrypted: a phone paired over TLS is never served over plain HTTP again.
function sessionCookie(req: IncomingMessage, token: string, maxAge: number): string {
  const secure = isSecureRequest(req);
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure && maxAge > 0 ? "; Secure" : ""}`;
}

async function onFavoritesSet(res: ServerResponse, body: unknown) {
  const { account, keys, on } = (body ?? {}) as { account?: unknown; keys?: unknown; on?: unknown };
  if (!isGalleryAccount(account) || !isFavoriteKeys(keys) || typeof on !== "boolean") return fail(res, 400, "That favorite isn't valid.");
  try {
    await resolveMediaPath((await getSettings()).mediaRoot, account, "");
    await setFavorites(account, keys, on);
  } catch (error) {
    if (error instanceof MediaPathError) return fail(res, 404, NO_SUCH_ACCOUNT);
    throw error;
  }
  sendJson(res, 200, { ok: true });
}

/** Carries out one checked phone action. The caller has already checked the phone's switch for it. */
async function runPhoneAction(action: PhoneAction, token: string, remoteOwnRunsOnly: boolean): Promise<{ status?: number; body: PhoneActionResult }> {
  await runQueue.whenReady();
  switch (action.action) {
    case "run.stop": {
      const run = isValidRunId(action.runId) ? (runQueue.get(action.runId) ?? (await getRun(action.runId))) : undefined;
      if (!run) return refused(404, NO_SUCH_RUN);
      if (remoteOwnRunsOnly && run.remote !== true) return refused(403, phoneForbiddenMessage("canManageRuns"));
      return (await runQueue.stop(action.runId)) ? ok() : refused(409, "That run is no longer active.");
    }
    case "run.again": {
      const prepared = await prepareRunAgain(action.runId);
      if (!prepared.ok) return refused(400, prepared.error);
      try {
        return ok({ runId: (await runQueue.enqueue(prepared.spec, { remote: true })).id });
      } catch (error) {
        if (error instanceof FolderBusyError) return refused(409, error.message);
        throw error;
      }
    }
    case "run.delete":
      if (!isValidRunId(action.runId)) return refused(404, NO_SUCH_RUN);
      return (await deleteFromHistory(action.runId)) ? ok() : refused(409, "That run can't be deleted right now.");
    case "runs.retryFailed": {
      const result = await retryFailedRuns(action.runIds, { remote: true });
      return result ? ok(result) : refused(409, "There are no failed runs to retry.");
    }
    case "runs.stopAll":
      return ok({ count: await runQueue.stopAll() });
    case "runs.clearQueue":
      return ok({ count: await runQueue.clearQueued() });
    case "runs.clearHistory": {
      const { removed, kept } = await clearHistory();
      return ok({ count: removed, ...(kept > 0 ? { kept } : {}) });
    }
    case "account.update": {
      const result = await updateAccountFolder(action.account, { remote: true, limit: action.limit, take: action.take });
      return result.ok ? ok({ runId: result.data.runId }) : { status: 409, body: result };
    }
    case "accounts.update": {
      const result = await updateAccountFolders(action.accounts, { remote: true, limit: action.limit, take: action.take });
      return result.ok ? ok({ started: result.data.started, skipped: result.data.skipped.length }) : { status: 500, body: result };
    }
    case "accounts.take": {
      const result = await changeTakes(action.accounts, action.take);
      return result.ok ? ok({ count: result.data.changed }) : { status: 409, body: result };
    }
    case "account.rename": {
      const result = await renameAccountFolder(action.account, action.to);
      return result.ok ? ok({ folder: result.data.folder }) : { status: 409, body: result };
    }
    case "account.set": {
      const result = await setFolderAccount({ folder: action.account, linked: action.linked });
      if (!result.ok) return { status: 409, body: result };
      const { folder, linked, readsAll } = result.data;
      return ok({ folder, linked, ...(readsAll ? { reads: "all" as const } : {}) });
    }
    case "account.split": {
      const result = await splitAccountFolder(action.account, newerTargets(action.targets));
      return result.ok ? ok({ folder: result.data.source, split: result.data }) : refused(409, result.error);
    }
    case "account.delete": {
      const result = await deleteAccountFolder(action.account);
      return result.ok ? ok({ folder: result.data.folder }) : refused(409, result.error);
    }
    case "account.restore": {
      const result = await restoreAccountFolder(action.account);
      return result.ok ? ok({ folder: result.data.folder }) : refused(409, result.error);
    }
    case "account.pause":
      return displayable(async () => ({ ok: true, count: (await setAccountPaused(action.account, action.paused)).length }));
    case "own.create":
    case "own.discard":
    case "own.drop":
      return ownFolderAction(action, token);
    // The phone reads how the check goes from `GET /m/api/account`, beside the accounts it lists.
    case "updates.check":
      return displayable(async () => {
        await updateChecker.start();
        return { ok: true };
      });
    case "updates.recheck": {
      const folders = resultsOf(await updateChecker.present()).flatMap((result) => (result.state === "unknown" ? [result.folder] : []));
      updateChecker.recheck(folders);
      return ok();
    }
    case "updates.stopCheck":
      return displayable(async () => {
        await updateChecker.cancel();
        return { ok: true };
      });
    case "files.delete": {
      const { deleted, failed, folderRemoved } = await recycleAccountFiles(action.account, action.paths);
      // So the duplicates a phone or the PC shows next don't list them again.
      forgetDuplicates(new Set(deleted.map((path) => fileIdOf(action.account, path))));
      return ok({ deleted, failed, ...(folderRemoved ? { folderRemoved } : {}) });
    }
    case "files.restore": {
      const { restored, failed } = await restoreAccountFiles(action.account, action.paths);
      return ok({ restored, failed });
    }
    case "settings.save":
      return displayable(async () => {
        await saveAndApplySettings(action.patch as Partial<Settings>);
        return { ok: true };
      });
    case "offline.save":
      return refused(400, COPIES_GONE);
    case "offline.retry":
      return ok();
    case "drive.save":
      return displayable(async () => {
        await applyDriveSettings(action.patch);
        return { ok: true };
      });
    case "drive.sync":
      await requestDriveSync();
      return ok();
    case "drive.clearCache":
      await clearDriveCache();
      return ok();
    case "drive.removals": {
      const phone = deviceIdOf(token);
      if (phone === null || !(await isDriveEnabled())) return ok({ removals: { stamp: "", ids: [] } });
      const removals = await askPhone(phone, action.stamp, action.held);
      if (removals.ids.length === 0 && action.stamp !== undefined) removeFromDriveSoon(5_000);
      return ok({ removals });
    }
    case "smooth.stop":
      cancelJob(action.id);
      return ok();
    case "smooth.delete":
      await removeCopy(action.id);
      return ok();
    case "smooth.clear":
      await clearCopies();
      return ok();
    case "storage.clear":
      return displayable(async () => {
        await clearStorage(action.id);
        return { ok: true };
      });
    case "storage.limit":
      return displayable(async () => {
        await setStorageLimit(action.id, action.limitMB);
        return { ok: true };
      });
    case "duplicates.scan":
      startDuplicateScan();
      return ok();
    case "captions.get":
      captionFiller.start();
      return ok();
    case "captions.stop":
      await captionFiller.stop();
      return ok();
    case "posts.seen": {
      const seen = action.seen.filter(({ account, keys }) => isGalleryAccount(account) && isFavoriteKeys(keys));
      // A phone's clock that is ahead would hide posts that aren't here yet.
      const now = Date.now();
      await markPostsSeen(seen.map(({ account, keys, at }) => ({ account, keys, at: Math.min(at, now) })));
      return ok();
    }
    case "posts.allSeen": {
      const at = Date.now();
      await markAllSeen((await listAccounts()).map(({ folder }) => folder), at);
      return ok({ at });
    }
    case "posts.undoAllSeen":
      return (await undoAllSeen(action.at)) ? ok() : refused(409, "That can't be undone anymore.");
  }
}

/** The settings a phone may see. */
const settingsForPhone = ({ cookies, defaultMedia, historyRetention, concurrency, schedule, removeEmptyAccounts, storyUpdates, saveCaptions }: Settings) => ({
  cookies, defaultMedia, historyRetention, concurrency, schedule, removeEmptyAccounts, storyUpdates, saveCaptions,
});

/** What a phone's queued change is held against. */
async function settingsView() {
  const drive = await getDriveSettings();
  const { enabled, cacheLimitMB, uploadConcurrency, paused, accounts } = drive;
  return { settings: settingsForPhone(await getSettings()), drive: { enabled, cacheLimitMB, uploadConcurrency, paused, accounts } };
}

async function onPhoneChange(res: ServerResponse, body: unknown, token: string) {
  const parsed = queuedRequestSchema.safeParse(body);
  if (!parsed.success) return fail(res, 400, INVALID);
  const { id, change } = parsed.data;
  const needed = QUEUED_PERMISSION[change.action];
  if (!deviceAccess(token)[needed]) return fail(res, 403, phoneForbiddenMessage(needed));
  const act = async (action: PhoneAction) => (await runPhoneAction(action, token, false)).body;
  const outcome = await takeInQueued(phoneKey(token), id, change, { act, view: settingsView });
  sendJson(res, 200, { ok: true, outcome });
}

/** Settings refusals throw messages written for display; a file system error gets a plain line instead. */
async function displayable(save: () => Promise<PhoneActionResult>): Promise<{ status?: number; body: PhoneActionResult }> {
  try {
    return { body: await save() };
  } catch (error) {
    if (error instanceof Error && !("code" in error)) return refused(400, error.message);
    console.error("grabberX: a phone's settings change failed.", error);
    return refused(500, "Those settings couldn't be saved.");
  }
}

async function onAct(res: ServerResponse, body: unknown, token: string) {
  const parsed = phoneActionSchema.safeParse(body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? INVALID);
  const action = parsed.data;
  const switches = deviceAccess(token);
  const needed = PHONE_ACTION_PERMISSION[action.action];
  // Stopping its own downloads has always come with "Can start downloads"; anyone else's needs "Can manage runs".
  const ownStopOnly = action.action === "run.stop" && !switches.canManageRuns && switches.canDownload;
  if (!switches[needed] && !ownStopOnly) return fail(res, 403, phoneForbiddenMessage(needed));
  try {
    const { status = 200, body: result } = await runPhoneAction(action, token, ownStopOnly);
    sendJson(res, status, result);
  } catch (error) {
    console.error(`grabberX: a phone's ${action.action} failed.`, error);
    fail(res, 500, "That didn't work on the PC. Try again.");
  }
}

/**
 * Pairing only over TLS, so the session token is never sent in clear (ADR-18). The phone sends its Drive public key
 * with the one-time code; that key is the only one its Drive access is ever sealed to.
 */
const onPair: Handler = async (req, res) => {
  if (!isSameSiteJsonPost(req.headers)) return fail(res, 400, INVALID);
  if (!isSecureRequest(req)) return fail(res, 426, PAIR_OVER_HTTPS);
  const body = await jsonBody(req, res, MAX_BODY_BYTES);
  if (!body) return;
  const ip = peerOf(req);
  const { token: code, driveKey } = (body.value ?? {}) as { token?: unknown; driveKey?: unknown };
  const phoneKey = driveKey === undefined || driveKey === null ? null : parsePhoneKey(driveKey);
  if ((driveKey ?? null) !== null && !phoneKey) return fail(res, 400, INVALID);
  const result = consumePairingToken(code, ip);
  if (!result.ok) {
    if (result.reason === "limited") {
      return fail(res, 429, "Too many tries. Wait a few minutes, then make a new code on the PC.", { "retry-after": String(result.retryAfterSeconds) });
    }
    // The same answer for a wrong, expired and used code, so a guesser learns nothing.
    return fail(res, 401, "That code didn't work. Make a new one on the PC.");
  }
  try {
    const { token } = await createDevice({
      userAgent: String(req.headers["user-agent"] ?? ""),
      ip,
      secure: true,
      ...(phoneKey ? { driveKey: phoneKeyText(phoneKey) } : {}),
    });
    sendJson(res, 200, { ok: true }, { "set-cookie": sessionCookie(req, token, COOKIE_MAX_AGE_SECONDS) });
  } catch (error) {
    if (error instanceof DeviceLimitError) return fail(res, 409, error.message);
    throw error;
  }
};

const onLogout: Handler = async (req, res) => {
  if (!isSameSiteJsonPost(req.headers)) return fail(res, 400, INVALID);
  await revokeSession(readSessionCookie(req.headers.cookie)).catch(() => false);
  sendJson(res, 200, { ok: true }, { "set-cookie": sessionCookie(req, "", 0) });
};

const summarize = (run: Run) => summarizeMobileRun(run, runQueue.queuePosition(run.id), runQueue.holdOf(run.id));

const onDownloadsStatus = read(async (_url, token) => {
  const canDownload = canDeviceDownload(token);
  await runQueue.whenReady();
  const byId = new Map((await listRuns(STATUS_RUN_LIMIT).catch(() => [])).map((run) => [run.id, run]));
  for (const run of runQueue.list()) byId.set(run.id, run);
  const runs = [...byId.values()].sort((a, b) => compareRunIds(a.id, b.id)).slice(0, STATUS_RUN_LIMIT).map(summarize);
  return ok({ canDownload, runs });
});

const onHistory = read(async () => {
  const all = await listRunsLive();
  return ok({ runs: all.slice(0, PHONE_HISTORY_LIMIT).map(summarize), total: all.length, now: Date.now() });
});

const onRun = read(async (url) => {
  const id = decodeURIComponent(url.pathname.slice("/m/api/history/".length));
  if (!isValidRunId(id)) return refused(404, NO_SUCH_RUN);
  const [run, settings, tail] = await Promise.all([getRunLive(id), getSettings(), readLogTail(id)]);
  if (!run) return refused(404, NO_SUCH_RUN);
  const lines = tail.text.split(/\r?\n/).filter(Boolean).slice(-PHONE_LOG_LINES);
  return ok({
    run: summarize(run),
    outcome: endMessage(run, settings.galleryDlPath) ?? null,
    // Settings travel over the network to the phone, so a proxy password or header in them is masked.
    settings: settingsRows(run).map(([term, value]) => [term, maskSecrets(value)]),
    log: lines.length > 0 ? maskSecrets(lines.join("\n")).split("\n") : [],
    now: Date.now(),
  });
});

/** Only the settings a phone may change are sent to it, never a path on the PC. */
const onSettings = read(async () => {
  const [settings, copiesLimitMB] = await Promise.all([getSettings(), getCopiesLimitMB()]);
  // Drive is experimental: if it can't be read, the rest of the settings still have to load.
  const drive = await phoneDriveView().catch((error: unknown) => {
    console.error("grabberX: could not read Google Drive for a phone.", error);
    return undefined;
  });
  return ok({
    settings: settingsForPhone(settings),
    // Only for a phone app from before the automatic offline copies were removed: it can't read the settings without it.
    offline: { enabled: false, quality: "high", phoneBudgetMB: 2000, pcCacheMB: copiesLimitMB, onlyWhenPluggedIn: true },
    drive,
  });
});

const onStorage = read(async () => ok({ storage: await pcStorage() }));

/** What the PC's List view says about each account, which the files themselves don't. */
async function accountStates() {
  const [accounts, runs, { mediaRoot, pausedAccounts }] = await Promise.all([listAccounts(), listRuns(Number.MAX_SAFE_INTEGER), getSettings()]);
  await runQueue.whenReady();
  const sources = await settleFolderSources(mediaRoot, accounts.filter((account) => !account.remote).map((account) => account.folder), runs, { save: false });
  const active = runQueue.list();
  const history = groupRunsByFolder(runs);
  const paused = new Set(pausedAccounts.map((name) => name.toLowerCase()));
  return accounts.map((account) => {
    const { folder, upToDate, lastRunFailed, lastRunAt, health } = enrichLibraryEntry(account, history.get(folderKey(account.folder)) ?? [], active, sources.get(folderKey(account.folder))?.source);
    const sites = sources.get(folderKey(folder))?.sites ?? [];
    return {
      folder,
      ...(sites.length > 1 ? { mixedSites: sites } : {}),
      ...(needsAccount(folder, history.get(folderKey(folder)) ?? [], sources.get(folderKey(folder))) ? { needsAccount: true } : {}),
      upToDate: upToDate === true,
      lastRunFailed: lastRunFailed === true,
      ...(lastRunAt ? { lastRunAt } : {}),
      // Older phones ignore it.
      ...(health ? { health } : {}),
      paused: paused.has(folder.toLowerCase()),
    };
  });
}

const onAccount = read(async (url) => {
  // Without a name: every account, for the phone's list.
  // `check` is the PC's Check for updates, for the phone's Updates screen; older phones ignore it.
  if (!url.searchParams.has("account")) return ok({ accounts: await accountStates(), check: await updateChecker.present() });
  const account = url.searchParams.get("account");
  if (!isGalleryAccount(account)) return refused(400, NO_SUCH_ACCOUNT);
  const { mediaRoot, pausedAccounts } = await getSettings();
  try {
    await resolveMediaPath(mediaRoot, account, "");
  } catch (error) {
    if (error instanceof MediaPathError) return refused(404, NO_SUCH_ACCOUNT);
    throw error;
  }
  // Which account it is, for Set account.
  if (url.searchParams.has("source")) return ok({ source: await accountOf(account) });
  if (url.searchParams.has("opened")) await countOpen(account);
  // What a split would do, for the phone to show before it asks for one (`account.split`).
  if (url.searchParams.has("split")) {
    const plan = await planAccountSplit(account);
    return plan.ok ? ok({ plan: plan.data }) : refused(409, plan.error);
  }
  const sources = await settleFolderSources(mediaRoot, [account], await listRuns(Number.MAX_SAFE_INTEGER), { save: false });
  const sites = sources.get(folderKey(account))?.sites ?? [];
  return ok({
    account,
    paused: pausedAccounts.some((name) => name.toLowerCase() === account.toLowerCase()),
    ...(sites.length > 1 ? { mixedSites: sites } : {}),
  });
});

/** A file's caption, date and post link from the metadata saved beside it; `post` is null when there is none. */
const onPostInfo = read(async (url) => {
  const account = url.searchParams.get("account");
  const path = url.searchParams.get("path");
  if (!isGalleryAccount(account) || !path) return refused(400, "That file isn't valid.");
  return ok({ post: await postMetadataFor(account, path) });
});

/** The job a phone's download request asks for, or null for a link that isn't an X post. */
async function remoteSpec(request: ReturnType<typeof remoteDownloadRequestSchema.parse>): Promise<unknown> {
  const settings = await getSettings();
  if (request.mode === "run") return request.spec;
  if (request.mode === "account" || request.mode === "link") {
    const target = request.mode === "account" ? { site: request.site ?? "x", account: request.account } : { site: "url", account: request.url };
    return { ...createDefaultSpec(settings), ...target, media: KIND_TO_MEDIA[request.kind], simulate: false };
  }
  const post = parseXPostUrl(request.url);
  if (!post) return null;
  return {
    site: "x",
    account: post.handle,
    postId: post.postId,
    media: "all",
    layout: { kind: "byType" },
    simulate: false,
    advanced: { ...DEFAULT_ADVANCED, cookies: { ...settings.cookies } },
  };
}

async function onDownloadStart(res: ServerResponse, body: unknown) {
  const parsed = remoteDownloadRequestSchema.safeParse(body);
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? INVALID);
  const input = await remoteSpec(parsed.data);
  if (input === null) return fail(res, 400, "Paste a valid X post link like https://x.com/username/status/123456.");
  const validated = await prepareNewRunSpec(input);
  if (!validated.ok) return fail(res, 400, validated.error);
  if (validated.spec.site === "url" && !(await isPublicUrl(validated.spec.account))) {
    return fail(res, 400, "A phone can only download from a public website, not from this PC or its network.");
  }
  let run: Run;
  try {
    run = await runQueue.enqueue(validated.spec, { remote: true });
  } catch (error) {
    if (error instanceof FolderBusyError) return fail(res, 409, error.message);
    throw error;
  }
  const position = runQueue.queuePosition(run.id);
  sendJson(res, 200, { ok: true, runId: run.id, position, run: summarizeMobileRun(run, position) });
}

async function onDownloadStop(res: ServerResponse, body: unknown) {
  const parsed = remoteStopRequestSchema.safeParse(body);
  if (!parsed.success || !isValidRunId(parsed.data.runId)) return fail(res, 400, NO_SUCH_RUN);
  const { runId } = parsed.data;
  await runQueue.whenReady();
  const run = runQueue.get(runId) ?? (await getRun(runId));
  if (!run) return fail(res, 404, NO_SUCH_RUN);
  if (run.remote !== true) return fail(res, 403, "Phones can only stop downloads started from a phone.");
  if (!(await runQueue.stop(runId))) return fail(res, 409, "That run is no longer active.");
  sendJson(res, 200, { ok: true });
}

const onDownloadHint = read(async (url) => {
  const query = url.searchParams;
  const parsed = accountHintInput.safeParse({
    site: query.get("site") ?? undefined,
    account: query.get("account") ?? "",
    folder: query.get("folder") || undefined,
  });
  const empty = { kind: "empty" };
  if (!parsed.success) return ok({ hint: empty });
  const hint = await getAccountHint(parsed.data).catch((error: unknown) => {
    console.error("grabberX: could not inspect the account for a phone.", error);
    return empty;
  });
  return ok({ hint });
});

const GZIP_MIN_BYTES = 2048;
const INDEX_CACHE_MAX = 4;

interface CachedIndexBody {
  json: Buffer;
  gzip?: Promise<Buffer>;
}

const indexBodyCache = () => globalSingleton("mobile.index-body-cache", () => new Map<string, CachedIndexBody>());

function acceptsGzip(req: IncomingMessage): boolean {
  const header = req.headers["accept-encoding"];
  if (!header) return false;
  const value = Array.isArray(header) ? header.join(",") : header;
  return /\bgzip\b/i.test(value);
}

function cachedIndexEntry(key: string, build: () => unknown): CachedIndexBody {
  const cache = indexBodyCache();
  let entry = cache.get(key);
  if (entry) {
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }
  entry = { json: Buffer.from(JSON.stringify(build()), "utf8") };
  cache.set(key, entry);
  if (cache.size > INDEX_CACHE_MAX) cache.delete(cache.keys().next().value!);
  return entry;
}

const onOfflineIndex = paired(async (req, res) => {
  const old = older.has(res);
  const held = [ifNoneMatchOf(req)?.replace(/"/g, ""), urlOf(req).searchParams.get("since")].map((version) => (old && version ? plainVersion(version) : version));
  const result = await buildOfflineIndex({ ifNoneMatch: held[0], since: held[1] });
  const etag = old ? `"${olderVersion(result.version)}"` : result.etag;
  if (result.notModified) {
    res.writeHead(304, { ...securityHeaders(), etag, "cache-control": "no-cache" });
    res.end();
    return;
  }
  const buildBody = () => {
    const payload = old ? { ...result.payload, version: olderVersion(result.version) } : result.payload;
    return old ? forOlderPhone(payload) : payload;
  };
  const entry: CachedIndexBody = result.payload.incremental
    ? { json: Buffer.from(JSON.stringify(buildBody()), "utf8") }
    : cachedIndexEntry(`${gatherHome()}|${result.version}|${old ? "old" : "new"}`, buildBody);
  const useGzip = acceptsGzip(req) && entry.json.length >= GZIP_MIN_BYTES;
  const body = useGzip
    ? await (entry.gzip ??= gzipAsync(entry.json).catch((error) => {
        entry.gzip = undefined;
        throw error;
      }))
    : entry.json;
  const headers: Record<string, string> = {
    ...securityHeaders(),
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-cache",
    etag,
    vary: "accept-encoding",
    "content-length": String(body.length),
    ...(useGzip ? { "content-encoding": "gzip" } : {}),
  };
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(200, headers);
  res.end(isHead(req) ? undefined : body);
});

const NO_COPIES = { planned: 0, ready: 0, pending: 0, failed: 0, readyBytes: 0, pendingBytes: 0 };

/** Only phone apps from before the automatic offline copies were removed ask this: there is nothing to keep. */
const onOfflinePlan = paired(async (req, res) => {
  const plan = {
    ok: true,
    enabled: false,
    epoch: "none",
    seq: 0,
    full: true,
    budgetBytes: 0,
    entries: [],
    removed: [],
    totals: NO_COPIES,
    paused: null,
    etaSeconds: null,
    ffmpeg: true,
  };
  sendJson(res, 200, plan, {}, isHead(req));
});

/** A media file of the library with its version, or undefined once a refusal has been answered. */
async function mediaFile(res: ServerResponse, account: string, path: string, headers: Record<string, string> = {}, head = false) {
  let file: Awaited<ReturnType<typeof statMediaFile>>;
  try {
    file = await statMediaFile(account, path);
  } catch (error) {
    if (error instanceof MediaPathError) return void fail(res, error.status, error.message, headers, head);
    console.error("grabberX: could not read a file for a phone.", error);
    return void fail(res, 500, "That file couldn't be read.", headers, head);
  }
  const kind = mediaKindOf(file.name);
  if (!kind) return void fail(res, 400, "That isn't a media file.", headers, head);
  return { file, kind, version: etagOf(file.info).replaceAll('"', "") };
}

const offlineCacheHeaders = (etag: string, versioned: boolean, modified: Date) => ({
  etag,
  "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
  "last-modified": modified.toUTCString(),
});

/** Answers 304 when the phone already holds `etag`. */
function notModified(req: IncomingMessage, res: ServerResponse, headers: { etag: string }): boolean {
  if (ifNoneMatchOf(req) !== headers.etag) return false;
  res.writeHead(304, { ...securityHeaders(), ...headers });
  res.end();
  return true;
}

const onOfflineThumb = paired(async (req, res) => {
  const query = urlOf(req).searchParams;
  const media = await mediaFile(res, query.get("account") ?? "", query.get("path") ?? "");
  if (!media) return;
  const { file, kind, version } = media;
  const versioned = query.get("v") === version;
  const headers = offlineCacheHeaders(etagOf(file.info), versioned, file.info.mtime);
  if (notModified(req, res, headers)) return;
  const outcome = await getOfflineThumbnail(file.full, kind, file.info);
  if (outcome.status === "unavailable") {
    const canvas = outcome.fallback === "canvas";
    return sendJson(
      res,
      canvas ? 501 : 404,
      { ok: false, fallback: outcome.fallback, error: canvas ? "Thumbnails are unavailable on this PC." : "No video thumbnail available." },
      { "x-offline-thumb-fallback": outcome.fallback },
    );
  }
  res.writeHead(200, { ...securityHeaders(), ...headers, "content-type": "image/webp", "content-length": String(outcome.bytes.length) });
  res.end(isHead(req) ? undefined : outcome.bytes);
});

/**
 * The Google sign-in and encryption keys, for a phone with "Can view Google Drive away from the PC" only. The switch is
 * read again after the answer is made, so one turned off meanwhile still sends nothing.
 */
async function onDriveAccess(res: ServerResponse, body: unknown, token: string) {
  const { publicKey, held } = (body ?? {}) as { publicKey?: unknown; held?: unknown };
  const key = parsePhoneKey(publicKey);
  if (!key) return fail(res, 400, INVALID);
  const pin = driveKeyMatch(token, phoneKeyText(key));
  if (pin === "forbidden") return fail(res, 403, phoneForbiddenMessage("canUseDrive"));
  if (pin === "unbound") return fail(res, 409, UNBOUND_DRIVE_KEY);
  if (pin === "other") return fail(res, 409, OTHER_DRIVE_KEY);
  const grant = await driveGrantFor(key, typeof held === "string" ? held : null).catch((error: unknown) => {
    if (error instanceof DriveKeysDamagedError) return null;
    throw error;
  });
  if (!grant) return fail(res, 503, "The PC can't read its Drive encryption keys. What this phone holds stays as it is.");
  if (!canDeviceUseDrive(token)) return fail(res, 403, phoneForbiddenMessage("canUseDrive"));
  sendJson(res, 200, grant);
}

const onPhoneAccounts = read(async () => ok({ accounts: await phoneAccounts() }));

const onPhoneArchive = paired(async (req, res) => {
  const lines = await archiveLines(urlOf(req).searchParams.get("account") ?? "");
  if (lines === null) return fail(res, 404, NO_SUCH_ACCOUNT, {}, isHead(req));
  const body = await gzipAsync(lines);
  const headers = { "content-type": "text/plain; charset=utf-8", "content-encoding": "gzip", "cache-control": "no-store", "content-length": String(body.length) };
  res.writeHead(200, { ...securityHeaders(), ...headers });
  res.end(isHead(req) ? undefined : body);
});

/** A long answer, made smaller for a phone that takes it so. */
async function sendLong(req: IncomingMessage, res: ServerResponse, body: object): Promise<void> {
  if (!acceptsGzip(req) || isHead(req)) return sendJson(res, 200, body, {}, isHead(req));
  const zipped = await gzipAsync(JSON.stringify(body));
  if (res.headersSent) return void res.destroy();
  res.writeHead(200, { ...securityHeaders(), "content-type": "application/json; charset=utf-8", "content-encoding": "gzip", "cache-control": "no-store", vary: "accept-encoding", "content-length": String(zipped.length) });
  res.end(zipped);
}

const onPhoneCaptions = paired(async (req, res) => {
  const account = urlOf(req).searchParams.get("account");
  if (account !== null) return sendLong(req, res, { ok: true, posts: isGalleryAccount(account) ? await captionRows(account) : [] });
  const reading = !(await readCaptions());
  await sendLong(req, res, { ok: true, reading, accounts: [...(await captionStamps())] });
});

const onPhoneLooks = paired(async (req, res) => {
  const account = urlOf(req).searchParams.get("account");
  if (account === null) return sendLong(req, res, { ok: true, accounts: [...(await lookStamps())] });
  if (!isGalleryAccount(account)) return fail(res, 404, NO_SUCH_ACCOUNT);
  const looks = await packedLooks(account);
  if (res.headersSent) return void res.destroy();
  res.writeHead(200, { ...securityHeaders(), "content-type": "application/octet-stream", "cache-control": "no-store", "content-length": String(looks.length) });
  res.end(isHead(req) ? undefined : looks);
});

async function onPhoneCaptionsAdd(res: ServerResponse, body: unknown) {
  const parsed = phoneCaptionsSchema.safeParse(body);
  if (!parsed.success || !isGalleryAccount(parsed.data.account)) return fail(res, 400, INVALID);
  const { account, posts } = parsed.data;
  try {
    // Before the account's files are here nothing would take these along to where it ends up.
    await resolveMediaPath((await getSettings()).mediaRoot, account, "");
  } catch (error) {
    if (error instanceof MediaPathError) return fail(res, 409, NO_SUCH_ACCOUNT);
    throw error;
  }
  await tellCaptions(account, posts.flatMap((row) => readCaptionRow(row) ?? []));
  sendJson(res, 200, { ok: true });
}

/** What is left of a body nobody read would be taken for the next request, whatever the answer was. */
const takesBytes =
  (handle: Handler): Handler =>
  async (req, res) => {
    try {
      await handle(req, res);
    } finally {
      discardRest(req);
    }
  };

/** The body is the file's own bytes, not JSON, so it has checks of its own. */
const onPhoneFile: Handler = takesBytes(async (req, res) => {
  if (!isSameOriginPost(req.headers)) return fail(res, 403, WRONG_ORIGIN);
  // No form can send this type, so no other site's page can make a browser do it.
  if (req.headers["content-type"] !== "application/octet-stream") return fail(res, 400, INVALID);
  await paired(async (_req, _res, token) => {
    if (!canDeviceDownload(token)) return fail(res, 403, DOWNLOAD_FORBIDDEN);
    const { status, body } = await receivePhoneFile(urlOf(req).searchParams, req);
    sendJson(res, status, body);
  })(req, res);
});

/** A part of a photo or video the person chose on the phone, by the rules the PC's own New folder and Add files have. */
const onOwnFile: Handler = takesBytes(async (req, res) => {
  if (!isSameOriginPost(req.headers)) return fail(res, 403, WRONG_ORIGIN);
  if (req.headers["content-type"] !== "application/octet-stream") return fail(res, 400, INVALID);
  await paired(async (_req, _res, token) => {
    if (!deviceAccess(token).canAddFiles) return fail(res, 403, phoneForbiddenMessage("canAddFiles"));
    const body = await readBytes(req, OWN_PART_BYTES);
    if (body === null) return fail(res, 413, TOO_LARGE);
    const answer = await receiveOwnFile(urlOf(req).searchParams, body);
    sendJson(res, answer.ok ? 200 : answer.status, answer);
  })(req, res);
});

const phoneKey = (token: string) => createHash("sha256").update(token).digest("hex");

/** Folders made since the app started, and the phone each was made for. Only that phone can take it back. */
const madeForPhones = new Map<string, string>();

async function ownFolderAction(action: Extract<PhoneAction, { action: "own.create" | "own.discard" | "own.drop" }>, token: string): Promise<{ status?: number; body: PhoneActionResult }> {
  if (action.action === "own.create") {
    const made = await createOwnFolder({ folder: action.folder, ...(action.linked ? { linked: action.linked } : {}) });
    if (!made.ok) return { status: 409, body: made };
    madeForPhones.set(folderKey(made.data.folder), phoneKey(token));
    return ok({ folder: made.data.folder });
  }
  if (action.action === "own.drop") await dropOwnFile(new URLSearchParams({ account: action.account, upload: action.upload }));
  else {
    if (madeForPhones.get(folderKey(action.account)) !== phoneKey(token)) return refused(409, "That folder wasn't made from this phone just now.");
    await discardOwnFolder(action.account);
    madeForPhones.delete(folderKey(action.account));
  }
  return ok();
}

const onSmooth = read(async () => ok({ library: await smoothLibrary() }));

const onSearch = read(async (url) => {
  const found = await searchPosts(url.searchParams.get("q") ?? "", { readOnly: true });
  if (!found) return ok({ accounts: [], cut: false, reading: false, noCaptions: false });
  const accounts = new Map<string, string[]>();
  for (const id of found.ids) {
    // An account's name holds no slash, a post's key can.
    const slash = id.indexOf("/");
    const account = id.slice(0, slash);
    accounts.set(account, [...(accounts.get(account) ?? []), id.slice(slash + 1)]);
  }
  return ok({ accounts: [...accounts].map(([folder, keys]) => ({ folder, keys })), cut: found.cut, reading: found.reading, noCaptions: found.noCaptions });
});

const onSimilar = read(async (url) => {
  const [account, path] = [url.searchParams.get("account"), url.searchParams.get("path")];
  if (account === null || path === null) return ok({ similar: { files: [], progress: similarProgress() } });
  try {
    return ok({ similar: await similarTo(account, path) });
  } catch (error) {
    if (error instanceof MediaPathError) return refused(error.status, error.message);
    throw error;
  }
});

const onCaptions = read(async () => ok({ captions: await captionFiller.state() }));

const onNewPosts = read(async () => ok({ accounts: [...(await newPostKeys())].map(([folder, posts]) => ({ folder, keys: posts.map(({ key }) => key) })) }));

/** Where the PC's duplicate finder is, and what it found last. */
const onDuplicates = read(async () => ok({ scan: await currentDuplicates() }));

/** A phone's choices on top of the PC's Motion settings, at no more frames than the phone set for slow motion. */
function describeForPhone(ask: PhoneSmoothAsk, speed: number) {
  return describeSmooth(ask.account, ask.path, screenRateOf(ask.screen), true, speed, {
    adjust: (saved) => phoneSmoothSettings(saved, ask),
    maxFps: phoneSpeedLimit(ask),
  });
}

const onSmoothInfo = read(async (url) => {
  const ask = phoneSmoothSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!ask.success) return refused(400, INVALID);
  const described = await describeForPhone(ask.data, speedOf(url.searchParams.get("speed")));
  if (described.kind === "error") return refused(described.status, described.error);
  if (described.kind === "unneeded") return ok({ needed: false });
  const { work, settings } = described;
  const copy = await findCopy(work.base, work.fps, settings.target === "screen" && work.plan.speed === 1);
  const info: PhoneSmoothInfo = {
    ok: true,
    needed: true,
    duration: work.plan.duration,
    saved: copy?.key ?? null,
    ai: null,
  };
  return { body: info };
});

/**
 * The user's own LSFG shaders, translated for a phone. `?bundle=1` sends them; without it, only which ones there are,
 * so a phone that holds the same ones downloads nothing. `?version=4` asks for LSFG 4's. A phone from before it asks for
 * no version and must get 3.1's; the answer names its version, which a PC from before it doesn't.
 */
const onSmoothLsfg = paired(async (req, res) => {
  const params = urlOf(req).searchParams;
  const asked = params.get("version") ?? "3.1";
  const version = LSFG_VERSIONS.find((entry) => entry === asked);
  if (!version) return fail(res, 400, "Update grabberX on your PC to use this version of LSFG.", {}, isHead(req));
  const dll = findLosslessDll((await getSmoothSettings()).lsfgDll);
  if (dll === null) return fail(res, 404, "Lossless Scaling wasn't found on the PC.", {}, isHead(req));
  if (!(await lsfgVersions(dll)).includes(version)) return fail(res, 404, lsfgNotInDll(version), {}, isHead(req));
  const bundle = await lsfgShaderBundle(dll, version);
  if (params.get("bundle") !== "1") return sendJson(res, 200, { ok: true, id: bundle.id, version }, {}, isHead(req));
  const { size } = await stat(bundle.path);
  serveFileRange(req, res, { path: bundle.path, size, contentType: "application/octet-stream" }, { "cache-control": "no-store" });
});

const onSmoothStream = paired(async (req, res) => {
  // A HEAD must not set the graphics card to work.
  if (isHead(req)) {
    res.writeHead(200, { ...securityHeaders(), "content-type": "video/mp4" });
    res.end();
    return;
  }
  const gone = new AbortController();
  // Closing after the last byte is the normal end, and must not count as the phone hanging up.
  res.once("close", () => {
    if (!res.writableFinished) gone.abort();
  });

  const params = urlOf(req).searchParams;
  const ask = phoneSmoothSchema.safeParse(Object.fromEntries(params));
  if (!ask.success) return fail(res, 400, INVALID);
  const described = await describeForPhone(ask.data, speedOf(params.get("speed")));
  if (described.kind === "error") return fail(res, described.status, described.error);
  if (described.kind === "unneeded") return fail(res, 409, "That video doesn't need smoothing.");
  const { work, settings } = described;
  const libs = toolsDirFor(work.settings);
  if (libs === null) return fail(res, 501, "Smooth motion isn't available in this build.");
  const copy = await findCopy(work.base, work.fps, settings.target === "screen" && work.plan.speed === 1);
  // A phone's video is always kept at 1×, whatever the PC keeps of its own, and never at another speed.
  const live = await openLiveSmooth(libs, work, Number(params.get("start")) || 0, !copy && work.plan.speed === 1, gone.signal);
  if (live === null) return;
  res.writeHead(200, { ...securityHeaders(), "content-type": "video/mp4", "cache-control": "no-store" });
  // `pipeline` stops the work when the phone goes away mid-video.
  pipeline(live.body, res, () => {});
});

// Only phone apps from before every engine could stream ask for this. It changes nothing in the library, so no switch.
async function onSmoothMake(res: ServerResponse, body: unknown) {
  const ask = phoneSmoothSchema.safeParse(body);
  if (!ask.success) return fail(res, 400, INVALID);
  const described = await describeForPhone(ask.data, 1);
  if (described.kind === "error") return fail(res, described.status, described.error);
  if (described.kind === "ready") {
    if (!enqueueForPhone(described.work)) return fail(res, 429, "The PC has enough videos waiting to be smoothed. Try again when some are done.");
  }
  sendJson(res, 200, { ok: true });
}

const onSmoothFile = paired(async (req, res) => {
  const key = urlOf(req).searchParams.get("key") ?? "";
  if (!isCopyKey(key)) return fail(res, 400, "That video isn't listed.", {}, isHead(req));
  const path = copyPath(key);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return fail(res, 404, "That video is no longer saved.", {}, isHead(req));
  // Watching it keeps it from being the next one cleared.
  void touchCopy(key).catch(() => {});
  // The same key can be made again after it expires; its version tells the phone's kept pieces of the old one apart.
  const etag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
  serveFileRange(req, res, { path, size: info.size, contentType: "video/mp4" }, { "cache-control": "no-store", etag });
});

const READ_CHUNK_BYTES = 1024 * 1024;

function serveFileRange(
  req: IncomingMessage,
  res: ServerResponse,
  served: { path: string; size: number; contentType: string },
  cacheHeaders: Record<string, string>,
): void {
  const range = parseRange(req.headers.range ?? null, served.size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...securityHeaders(), ...cacheHeaders, "content-range": `bytes */${served.size}` });
    res.end();
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, served.size - 1);
  res.writeHead(range ? 206 : 200, {
    ...securityHeaders(),
    ...cacheHeaders,
    "content-type": served.contentType,
    "accept-ranges": "bytes",
    "content-length": String(served.size === 0 ? 0 : end - start + 1),
    ...(range ? { "content-range": `bytes ${start}-${end}/${served.size}` } : {}),
  });
  if (isHead(req) || served.size === 0) {
    res.end();
    return;
  }
  // `pipeline` closes the file when the phone goes away, and cuts the answer short if reading fails. Read a megabyte at a
  // time rather than Node's 64 KB: a heavy smooth copy then goes out in far fewer, larger writes.
  pipeline(createReadStream(served.path, { start, end, highWaterMark: READ_CHUNK_BYTES }), res, () => {});
}

const onOfflineFile = paired(async (req, res) => fail(res, 403, COPIES_GONE, {}, isHead(req)));

/** A copy of kind "pass" is the original file itself: it was already small and playable, so nothing was written. */
const servedCopy = (copy: CachedCopy, file: Awaited<ReturnType<typeof statMediaFile>>) =>
  copy.kind === "pass"
    ? { path: file.full, size: file.info.size, contentType: copy.contentType }
    : { path: copy.path!, size: copy.size, contentType: copy.contentType };

/** Most pictures are ready within this, so the phone gets them with its first request. */
const COPY_WAIT_MS = 2000;

/** How soon a phone asks again for a copy being made, and the longest it is told to wait for one that failed. */
const COPY_RETRY_S = 5;
const MAX_COPY_RETRY_S = 3600;

/**
 * One file in a quality its owner picked on the phone ("Keep on this phone"). For any file of the library: the phone may
 * read every original anyway.
 */
const onMediaCopy = paired(async (req, res) => {
  const query = urlOf(req).searchParams;
  const account = query.get("account") ?? "";
  const path = query.get("path") ?? "";
  const quality = OFFLINE_QUALITIES.find((value) => value === query.get("quality"));
  const state = (value: KeptCopyState) => ({ [KEPT_COPY_HEADER]: value });
  // Every refusal carries the header, so a phone can tell a missing file from a PC that doesn't know this address.
  if (!account || !path || !quality) return fail(res, 400, INVALID, state("missing"), isHead(req));
  const media = await mediaFile(res, account, path, state("missing"), isHead(req));
  if (!media) return;
  const { file, kind, version } = media;
  // The phone checks what it gets against the version it listed, so another version is of no use to it.
  if (query.get("v") !== version) return fail(res, 409, "That file has changed since it was listed.", state("changed"), isHead(req));

  const slash = path.lastIndexOf("/");
  const maker = getCopyMaker();
  const wanted = {
    id: `${account}/${path}`,
    account,
    folder: path.slice(0, Math.max(0, slash)),
    filename: path.slice(slash + 1),
    kind,
    size: file.info.size,
    mtime: Math.floor(file.info.mtimeMs),
    v: version,
  };
  const copy = await maker.request(wanted, quality, COPY_WAIT_MS);
  if (copy === "refused") {
    const noFfmpeg = kind === "video" && maker.ffmpegMissing;
    return fail(res, noFfmpeg ? 501 : 422, "The PC can't make a smaller copy of this file.", state("refused"), isHead(req));
  }
  // A download must not take this answer for the start of the file, so only a HEAD gets a 2xx.
  if (copy === "preparing") {
    // A copy that failed waits minutes before the PC tries it again; asking every few seconds meanwhile only holds
    // one of the phone's download slots.
    const retryAfter = Math.min(MAX_COPY_RETRY_S, Math.max(COPY_RETRY_S, Math.ceil(maker.retryDelay(wanted, quality) / 1000)));
    return sendJson(res, isHead(req) ? 202 : 503, { ok: false, preparing: true, retryAfter }, { ...state("preparing"), "retry-after": String(retryAfter) }, isHead(req));
  }
  const headers = { ...offlineCacheHeaders(`"${version}-${offlinePresetId(kind, quality)}"`, true, file.info.mtime), ...state("ready") };
  if (notModified(req, res, headers)) return;
  serveFileRange(req, res, servedCopy(copy, file), headers);
});

async function sendMedia(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { status, headers, body } = await mediaAnswer(urlOf(req).searchParams, {
    range: req.headers.range ?? null,
    ifNoneMatch: ifNoneMatchOf(req) ?? null,
  });
  // A phone scrolling past a tile hangs up before the file is found (or resets an HTTP/2 stream).
  const gone = res.destroyed || res.writableEnded;
  const sendsBody = !gone && req.method !== "HEAD";
  if (body?.kind === "stream" && !sendsBody) void body.stream.cancel().catch(() => {});
  if (gone) return;
  res.writeHead(status, { ...headers, ...securityHeaders() });
  if (!sendsBody || body === null || body.kind === "bytes") {
    res.end(sendsBody && body?.kind === "bytes" ? body.bytes : undefined);
    return;
  }
  const source =
    body.kind === "file"
      ? createReadStream(body.path, { start: body.start, end: body.end })
      : Readable.fromWeb(body.stream as WebReadableStream<Uint8Array>);
  // `pipeline` closes the file when the phone goes away mid-video, and cuts the answer short if reading fails.
  pipeline(source, res, () => {});
}

/**
 * `GET`/`HEAD /api/media`, answered by the gateway itself. Passing every thumbnail, photo and video chunk on to
 * the app cost a second HTTP request each. The gateway has already checked the session.
 */
export const serveMobileMedia = guard("That file couldn't be read.", sendMedia);

export function createMobileHooks(): GatewayHooks {
  return {
    authorize: (token, ip, secure) => authorizeSession(token, ip, secure),
    canDownload: (token) => canDeviceDownload(token),
    canFavorite: (token) => canDeviceFavorite(token),
    onFavoritesAccess: guard("Favorites couldn't be read.", read(async (_url, token) => ok({ canFavorite: canDeviceFavorite(token) }))),
    onFavoritesSet: guard("Favorites couldn't be saved.", write(MAX_FAVORITES_BODY_BYTES, onFavoritesSet, canDeviceFavorite, FAVORITES_FORBIDDEN)),
    // Every switch this phone has, so its screens offer only what it may do.
    onAccess: guard("This phone's access couldn't be read.", read(async (_url, token) => ok({ access: deviceAccess(token), limits: PC_LIMITS_NOW, knows: PHONE_KNOWS }))),
    onHistory: guard("History couldn't be read.", onHistory),
    onRun: guard("That run couldn't be read.", onRun),
    onSettings: guard("The PC's settings couldn't be read.", onSettings),
    onStorage: guard("The PC's storage couldn't be read.", onStorage),
    onAccount: guard("That account couldn't be read.", onAccount),
    onPostInfo: guard("That post couldn't be read.", onPostInfo),
    onAct: guard("That didn't work on the PC. Try again.", write(PHONE_ACT_BODY_BYTES, onAct)),
    onDriveAccess: guard(
      "Google Drive access couldn't be read.",
      write(MAX_BODY_BYTES, onDriveAccess, canDeviceUseDrive, phoneForbiddenMessage("canUseDrive")),
    ),
    onPhoneAccounts: guard("The PC's accounts couldn't be read.", onPhoneAccounts),
    onTakes: guard("What updates get couldn't be read.", read(async (url) => {
      const accounts = url.searchParams.getAll("account");
      return ok({ takes: await accountTakes(accounts.length > 0 ? accounts : (await listAccounts()).map((entry) => entry.folder)) });
    })),
    onPhoneArchive: guard("That account couldn't be read.", onPhoneArchive),
    onPhoneLease: guard(
      "That didn't work on the PC. Try again.",
      write(MAX_BODY_BYTES, async (res, body, token) => {
        const result = await phoneLease(phoneKey(token), body);
        sendJson(res, result.status, result.body);
      }, canDeviceDownload, DOWNLOAD_FORBIDDEN),
    ),
    onPhoneRun: guard(
      "That run couldn't be saved.",
      write(MAX_PHONE_RUN_BYTES, async (res, body) => {
        const result = await recordPhoneRun(body);
        sendJson(res, result.status, result.body);
      }, canDeviceDownload, DOWNLOAD_FORBIDDEN),
    ),
    onPhoneFile: guard("That file couldn't be saved.", onPhoneFile),
    onPhoneChange: guard("That didn't work on the PC. Try again.", write(QUEUED_BODY_BYTES, onPhoneChange)),
    onPhoneLooks: guard("What the pictures look like couldn't be read.", onPhoneLooks),
    onPhoneCaptions: guard("The captions couldn't be read.", onPhoneCaptions),
    onPhoneCaptionsAdd: guard("The captions couldn't be saved.", write(CAPTIONS_BODY_BYTES, onPhoneCaptionsAdd, canDeviceDownload, DOWNLOAD_FORBIDDEN)),
    onOwnFile: guard("The file couldn't be saved. Try again.", onOwnFile),
    onPair: guard("Pairing failed. Try again.", onPair),
    onLogout: guard("This phone couldn't be signed out.", onLogout),
    onDownloadsStatus: guard("Downloads couldn't be read.", onDownloadsStatus),
    onDownloadHint: guard("That account couldn't be read.", onDownloadHint),
    onDownloadStart: guard("The download couldn't be started.", write(MAX_DOWNLOAD_BODY_BYTES, onDownloadStart, canDeviceDownload, DOWNLOAD_FORBIDDEN)),
    onDownloadStop: guard("The run couldn't be stopped.", write(MAX_BODY_BYTES, onDownloadStop, canDeviceDownload, DOWNLOAD_FORBIDDEN)),
    onOfflineIndex: guard("The library's list of files couldn't be read.", onOfflineIndex),
    onOfflinePlan: guard("The offline plan couldn't be built.", onOfflinePlan),
    onOfflineThumb: guard("That thumbnail couldn't be built.", onOfflineThumb),
    onOfflineFile: guard("That offline copy couldn't be built.", onOfflineFile),
    onMediaCopy: guard("That copy couldn't be built.", onMediaCopy),
    onSmooth: guard("The processed videos couldn't be read.", onSmooth),
    onSearch: guard("The posts couldn't be searched.", onSearch),
    onSimilar: guard("The pictures couldn't be compared.", onSimilar),
    onCaptions: guard("The captions couldn't be read.", onCaptions),
    onNewPosts: guard("The new posts couldn't be read.", onNewPosts),
    onDuplicates: guard("The duplicates couldn't be read.", onDuplicates),
    onSmoothFile: guard("That video couldn't be read.", onSmoothFile),
    onSmoothInfo: guard("Smooth motion couldn't be checked.", onSmoothInfo),
    onSmoothStream: guard("Smooth motion couldn't run on this video.", onSmoothStream),
    onSmoothMake: guard("That video couldn't be queued.", write(PHONE_ACT_BODY_BYTES, onSmoothMake)),
    onSmoothLsfg: guard("The PC couldn't prepare LSFG for this phone.", onSmoothLsfg),
  };
}
