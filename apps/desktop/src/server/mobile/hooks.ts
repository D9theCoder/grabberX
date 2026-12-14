import "server-only";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline, Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import {
  isSameOriginPost,
  peerOf,
  readSessionCookie,
  SESSION_COOKIE,
  securityHeaders,
} from "@/server/mobile/gateway";
import type { GatewayHooks } from "@/server/mobile/gateway";
import {
  authorizeSession,
  canDeviceDownload,
  canDeviceFavorite,
  createDevice,
  deviceAccess,
  DeviceLimitError,
  revokeSession,
} from "@/server/mobile/devices";
import { PHONE_ACT_BODY_BYTES, PHONE_ACTION_PERMISSION, phoneActionSchema, phoneForbiddenMessage } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction, PhoneActionResult } from "@grabberx/shared/lib/mobile-actions";
import { clearDriveCache } from "@/server/drive/cache";
import { phoneSmoothSchema, phoneSmoothSettings, phoneSpeedLimit } from "@grabberx/shared/lib/phone-smooth";
import type { PhoneSmoothAsk, PhoneSmoothInfo } from "@grabberx/shared/lib/phone-smooth";
import { aiEngineReady } from "@/server/smooth/ai-runtime";
import { clearCopies, copyPath, findCopy, isCopyKey, removeCopy, touchCopy } from "@/server/smooth/cache";
import { cancelJob, enqueue, jobItem } from "@/server/smooth/jobs";
import { openLiveSmooth } from "@/server/smooth/live";
import { smoothLibrary } from "@/server/smooth/overview";
import { describeSmooth } from "@/server/smooth/request";
import { screenRateOf, speedOf } from "@/server/smooth/screen";
import { toolsDirFor } from "@/server/smooth/stream";
import { findLosslessDll, lsfgShaderBundle } from "@/server/smooth/lsfg";
import { getSmoothSettings } from "@/server/smooth/settings";
import { isLiveEngine } from "@grabberx/shared/lib/interpolation";
import { applyDriveSettings, phoneDriveView, requestDriveSync } from "@/server/drive/commands";
import { prepareRunAgain, retryFailedRuns } from "@/server/run-commands";
import { recycleAccountFiles } from "@/server/file-commands";
import { renameAccountFolder, updateAccountFolder, updateAccountFolders } from "@/server/library-commands";
import { notifyOfflineSettingsChanged } from "@/server/offline/engine";
import { saveOfflineSettings } from "@/server/offline/settings";
import { saveAndApplySettings, setAccountPaused } from "@/server/settings-commands";
import type { Settings } from "@grabberx/shared/lib/spec";
import { consumePairingToken } from "@/server/mobile/pairing";
import { classifyPeer } from "@/server/mobile/network";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { isAccountIncluded, isKindIncluded, offlinePresetId } from "@grabberx/shared/lib/offline";
import {
  KIND_TO_MEDIA,
  remoteDownloadRequestSchema,
  remoteStopRequestSchema,
  summarizeMobileRun,
} from "@grabberx/shared/lib/mobile-downloads";
import { maskSecrets } from "@/lib/mask";
import { endMessage } from "@grabberx/shared/lib/run-copy";
import { compareRunIds } from "@/lib/run-order";
import { settingsRows } from "@/lib/run-settings";
import { createDefaultSpec, DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import type { Run } from "@grabberx/shared/lib/spec";
import { enrichLibraryEntry, folderKey, groupRunsByFolder } from "@/lib/update-spec";
import { parseXPostUrl } from "@/lib/x-url";
import { isFavoriteKeys, isGalleryAccount } from "@/server/gallery-input";
import { setFavorites } from "@/server/gallery-state";
import { etagOf, MediaPathError, parseRange, resolveMediaPath, statMediaFile } from "@/server/media";
import { mediaAnswer } from "@/server/media-response";
import { getOfflineEngine } from "@/server/offline/engine";
import { buildOfflineIndex, isFileInOfflineSelection } from "@/server/offline/index";
import { getOfflineSettings } from "@/server/offline/settings";
import { getOfflineThumbnail } from "@/server/offline/thumbs";
import { getRunLive, listRunsLive } from "@/server/history";
import { getAccountHint, listAccounts } from "@/server/library";
import { runQueue } from "@/server/run-queue";
import { accountHintInput, prepareNewRunSpec } from "@/server/run-request";
import { clearFinishedRuns, deleteRun, getRun, getSettings, isValidRunId, listRuns, readLogTail } from "@/server/store";

const MAX_BODY_BYTES = 1024;
const MAX_DOWNLOAD_BODY_BYTES = 16 * 1024;
// Room for a full batch of FAVORITE_BATCH post keys.
const MAX_FAVORITES_BODY_BYTES = 256 * 1024;
const COOKIE_MAX_AGE_SECONDS = 365 * 24 * 3600;
const STATUS_RUN_LIMIT = 20;
/** A phone lists this many runs; the rest stay on the PC's History page. */
const PHONE_HISTORY_LIMIT = 300;
/** A phone screen holds far fewer lines than the desktop's 2,000; the full log stays on the PC. */
const PHONE_LOG_LINES = 400;

const FAVORITES_FORBIDDEN_MESSAGE =
  "Favorites are read-only on this phone. Turn on \"Can change favorites\" for it in grabberX on the PC.";
const DOWNLOAD_FORBIDDEN_MESSAGE =
  "Downloads are turned off for this phone. Turn on \"Can start downloads\" for this phone in grabberX on the PC.";

function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string | string[]> = {},
  headOnly = false,
): void {
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extra,
  });
  if (headOnly) {
    res.end();
    return;
  }
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const declared = Number(req.headers["content-length"] ?? 0);
    if (Number.isFinite(declared) && declared > maxBytes) {
      finish(null);
      req.destroy();
      return;
    }
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        finish(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => finish(null));
  });
}

/**
 * A cross-site form cannot send application/json without a preflight, and a browser that does send an Origin
 * must send the one that matches the address it is talking to.
 */
export function isSameSiteJsonPost(headers: IncomingMessage["headers"]): boolean {
  if (!(headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return false;
  return isSameOriginPost(headers);
}

function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}

const CLEAR_COOKIE = `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;

// Only set Secure when behind a loopback HTTPS proxy (Tailscale Serve). On the LAN gateway port, both
// http:// and https:// are served on the same port, so omitting Secure lets a paired phone switch between them.
function cameOverHttps(req: IncomingMessage): boolean {
  return classifyPeer(peerOf(req)) === "loopback" && req.headers["x-forwarded-proto"] === "https";
}

function requireWriteAccess(
  req: IncomingMessage,
  res: ServerResponse,
  allowed: (token: string) => boolean = canDeviceDownload,
  forbidden: string = DOWNLOAD_FORBIDDEN_MESSAGE,
): { ok: true; token: string } | { ok: false } {
  if (!isSameOriginPost(req.headers)) {
    json(res, 403, { ok: false, error: "That request didn't come from this page." });
    return { ok: false };
  }
  if (!isSameSiteJsonPost(req.headers)) {
    json(res, 400, { ok: false, error: "That request wasn't valid." });
    return { ok: false };
  }
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req)) || !token) {
    json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
    return { ok: false };
  }
  if (!allowed(token)) {
    json(res, 403, { ok: false, error: forbidden });
    return { ok: false };
  }
  return { ok: true, token };
}

async function onFavoritesAccess(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  json(res, 200, { ok: true, canFavorite: canDeviceFavorite(token) }, {}, (req.method ?? "GET").toUpperCase() === "HEAD");
}

async function onFavoritesSet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireWriteAccess(req, res, canDeviceFavorite, FAVORITES_FORBIDDEN_MESSAGE).ok) return;

  const raw = await readBody(req, MAX_FAVORITES_BODY_BYTES);
  if (raw === null) return json(res, 413, { ok: false, error: "That request was too large." });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(res, 400, { ok: false, error: "That request wasn't valid." });
  }
  const { account, keys, on } = (body ?? {}) as { account?: unknown; keys?: unknown; on?: unknown };
  if (!isGalleryAccount(account) || !isFavoriteKeys(keys) || typeof on !== "boolean") {
    return json(res, 400, { ok: false, error: "That favorite isn't valid." });
  }

  try {
    await resolveMediaPath((await getSettings()).mediaRoot, account, "");
  } catch (error) {
    if (error instanceof MediaPathError) return json(res, 404, { ok: false, error: "That account doesn't exist." });
    console.error("grabberX: could not check an account for a phone's favorite.", error);
    return json(res, 500, { ok: false, error: "Favorites couldn't be saved." });
  }
  try {
    await setFavorites(account, keys, on);
  } catch (error) {
    console.error("grabberX: could not save a phone's favorites.", error);
    return json(res, 500, { ok: false, error: "Favorites couldn't be saved." });
  }
  json(res, 200, { ok: true });
}

async function onAccess(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  json(res, 200, { ok: true, access: deviceAccess(token) }, {}, (req.method ?? "GET").toUpperCase() === "HEAD");
}

/** Carries out one checked phone action. The caller has already checked the phone's switch for it. */
async function runPhoneAction(action: PhoneAction, remoteOwnRunsOnly: boolean): Promise<{ status: number; body: PhoneActionResult }> {
  await runQueue.whenReady();
  switch (action.action) {
    case "run.stop": {
      if (!isValidRunId(action.runId)) return { status: 404, body: { ok: false, error: "That run doesn't exist." } };
      const run = runQueue.get(action.runId) ?? (await getRun(action.runId));
      if (!run) return { status: 404, body: { ok: false, error: "That run doesn't exist." } };
      if (remoteOwnRunsOnly && run.remote !== true) {
        return { status: 403, body: { ok: false, error: phoneForbiddenMessage("canManageRuns") } };
      }
      if (!(await runQueue.stop(action.runId))) return { status: 409, body: { ok: false, error: "That run is no longer active." } };
      return { status: 200, body: { ok: true } };
    }
    case "run.again": {
      const prepared = await prepareRunAgain(action.runId);
      if (!prepared.ok) return { status: 400, body: { ok: false, error: prepared.error } };
      const run = await runQueue.enqueue(prepared.spec, { remote: true });
      return { status: 200, body: { ok: true, runId: run.id } };
    }
    case "run.delete": {
      if (!isValidRunId(action.runId)) return { status: 404, body: { ok: false, error: "That run doesn't exist." } };
      if (!(await deleteRun(action.runId))) {
        return { status: 409, body: { ok: false, error: "That run can't be deleted right now." } };
      }
      return { status: 200, body: { ok: true } };
    }
    case "runs.retryFailed": {
      const result = await retryFailedRuns(action.runIds, { remote: true });
      if (!result) return { status: 409, body: { ok: false, error: "There are no failed runs to retry." } };
      return { status: 200, body: { ok: true, ...result } };
    }
    case "runs.stopAll":
      return { status: 200, body: { ok: true, count: await runQueue.stopAll() } };
    case "runs.clearQueue":
      return { status: 200, body: { ok: true, count: await runQueue.clearQueued() } };
    case "runs.clearHistory":
      return { status: 200, body: { ok: true, count: await clearFinishedRuns() } };
    case "account.update": {
      const result = await updateAccountFolder(action.account, { remote: true });
      return result.ok ? { status: 200, body: { ok: true, runId: result.data.runId } } : { status: 409, body: result };
    }
    case "accounts.update": {
      const result = await updateAccountFolders(action.accounts, { remote: true });
      if (!result.ok) return { status: 500, body: result };
      return { status: 200, body: { ok: true, started: result.data.started, skipped: result.data.skipped.length } };
    }
    case "account.rename": {
      const result = await renameAccountFolder(action.account, action.to);
      return result.ok ? { status: 200, body: { ok: true, folder: result.data.folder } } : { status: 409, body: result };
    }
    case "account.pause":
      return displayable(async () => ({ ok: true, count: (await setAccountPaused(action.account, action.paused)).length }));
    case "files.delete": {
      const { deleted, failed } = await recycleAccountFiles(action.account, action.paths);
      return { status: 200, body: { ok: true, deleted, failed } };
    }
    case "settings.save":
      return displayable(async () => {
        await saveAndApplySettings(action.patch as Partial<Settings>);
        return { ok: true };
      });
    case "offline.save":
      return displayable(async () => {
        await saveOfflineSettings(action.patch);
        notifyOfflineSettingsChanged();
        return { ok: true };
      });
    case "drive.save":
      return displayable(async () => {
        await applyDriveSettings(action.patch);
        return { ok: true };
      });
    case "drive.sync":
      await requestDriveSync();
      return { status: 200, body: { ok: true } };
    case "drive.clearCache":
      await clearDriveCache();
      return { status: 200, body: { ok: true } };
    case "smooth.stop":
      cancelJob(action.id);
      return { status: 200, body: { ok: true } };
    case "smooth.delete":
      await removeCopy(action.id);
      return { status: 200, body: { ok: true } };
    case "smooth.clear":
      await clearCopies();
      return { status: 200, body: { ok: true } };
  }
}

/** Settings refusals throw messages written for display; a file system error gets a plain line instead. */
async function displayable(save: () => Promise<PhoneActionResult>): Promise<{ status: number; body: PhoneActionResult }> {
  try {
    return { status: 200, body: await save() };
  } catch (error) {
    if (error instanceof Error && !("code" in error)) return { status: 400, body: { ok: false, error: error.message } };
    console.error("grabberX: a phone's settings change failed.", error);
    return { status: 500, body: { ok: false, error: "Those settings couldn't be saved." } };
  }
}

async function onAct(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const access = requireWriteAccess(req, res, () => true);
  if (!access.ok) return;
  const raw = await readBody(req, PHONE_ACT_BODY_BYTES);
  if (raw === null) return json(res, 413, { ok: false, error: "That request was too large." });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(res, 400, { ok: false, error: "That request wasn't valid." });
  }
  const parsed = phoneActionSchema.safeParse(body);
  if (!parsed.success) return json(res, 400, { ok: false, error: parsed.error.issues[0]?.message ?? "That request wasn't valid." });

  const action = parsed.data;
  const switches = deviceAccess(access.token);
  const needed = PHONE_ACTION_PERMISSION[action.action];
  // Stopping its own downloads has always come with "Can start downloads"; anyone else's needs "Can manage runs".
  const ownStopOnly = action.action === "run.stop" && !switches.canManageRuns && switches.canDownload;
  if (!switches[needed] && !ownStopOnly) return json(res, 403, { ok: false, error: phoneForbiddenMessage(needed) });

  try {
    const { status, body: result } = await runPhoneAction(action, ownStopOnly);
    json(res, status, result);
  } catch (error) {
    console.error(`grabberX: a phone's ${action.action} failed.`, error);
    json(res, 500, { ok: false, error: "That didn't work on the PC. Try again." });
  }
}

async function onPair(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isSameSiteJsonPost(req.headers)) return json(res, 400, { ok: false, error: "That request wasn't valid." });
  const raw = await readBody(req);
  if (raw === null) return json(res, 413, { ok: false, error: "That request was too large." });
  let token: unknown;
  try {
    token = (JSON.parse(raw) as { token?: unknown }).token;
  } catch {
    return json(res, 400, { ok: false, error: "That request wasn't valid." });
  }

  const ip = peerOf(req);
  const result = consumePairingToken(token, ip);
  if (!result.ok) {
    if (result.reason === "limited") {
      return json(
        res,
        429,
        { ok: false, error: "Too many tries. Wait a few minutes, then make a new code on the PC." },
        { "retry-after": String(result.retryAfterSeconds) },
      );
    }
    // The same answer for a wrong, expired and used code, so a guesser learns nothing.
    return json(res, 401, { ok: false, error: "That code didn't work. Make a new one on the PC." });
  }

  try {
    const { token: session } = await createDevice({ userAgent: String(req.headers["user-agent"] ?? ""), ip });
    json(res, 200, { ok: true }, { "set-cookie": sessionCookie(session, cameOverHttps(req)) });
  } catch (error) {
    if (error instanceof DeviceLimitError) return json(res, 409, { ok: false, error: error.message });
    console.error("grabberX: could not pair a phone.", error);
    json(res, 500, { ok: false, error: "Pairing failed. Try again." });
  }
}

async function onLogout(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isSameSiteJsonPost(req.headers)) return json(res, 400, { ok: false, error: "That request wasn't valid." });
  await revokeSession(readSessionCookie(req.headers.cookie)).catch(() => false);
  json(res, 200, { ok: true }, { "set-cookie": CLEAR_COOKIE });
}

async function onDownloadsStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  const canDownload = canDeviceDownload(token);
  await runQueue.whenReady();
  const live = new Map(runQueue.list().map((run) => [run.id, run]));
  const persisted = await listRuns(STATUS_RUN_LIMIT).catch(() => []);
  const byId = new Map<string, Run>();
  for (const run of persisted) byId.set(run.id, live.get(run.id) ?? run);
  for (const [id, run] of live) {
    if (!byId.has(id)) byId.set(id, run);
  }
  const runs = [...byId.values()]
    .sort((a, b) => compareRunIds(a.id, b.id))
    .slice(0, STATUS_RUN_LIMIT)
    .map((run) => summarizeMobileRun(run, runQueue.queuePosition(run.id)));

  json(
    res,
    200,
    { ok: true, canDownload, runs },
    {},
    (req.method ?? "GET").toUpperCase() === "HEAD",
  );
}

/** A session-protected read: 401 without a pairing, 500 with a plain line when the PC can't read it. */
function read(failure: string, handle: (url: URL) => Promise<{ status?: number; body: object }>) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!authorizeSession(readSessionCookie(req.headers.cookie), peerOf(req))) {
      return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
    }
    const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";
    try {
      const { status = 200, body } = await handle(new URL(req.url ?? "/", "http://gateway.invalid"));
      json(res, status, body, {}, headOnly);
    } catch (error) {
      console.error(`grabberX: ${failure}`, error);
      json(res, 500, { ok: false, error: failure }, {}, headOnly);
    }
  };
}

const NO_RUN = { status: 404, body: { ok: false, error: "That run doesn't exist." } };

const onHistory = read("History couldn't be read.", async () => {
  const all = await listRunsLive();
  const runs = all.slice(0, PHONE_HISTORY_LIMIT).map((run) => summarizeMobileRun(run, runQueue.queuePosition(run.id)));
  return { body: { ok: true, runs, total: all.length, now: Date.now() } };
});

const onRun = read("That run couldn't be read.", async (url) => {
  const id = decodeURIComponent(url.pathname.slice("/m/api/history/".length));
  if (!isValidRunId(id)) return NO_RUN;
  const [run, settings, tail] = await Promise.all([getRunLive(id), getSettings(), readLogTail(id)]);
  if (!run) return NO_RUN;
  const lines = tail.text.split(/\r?\n/).filter(Boolean).slice(-PHONE_LOG_LINES);
  return {
    body: {
      ok: true,
      run: summarizeMobileRun(run, runQueue.queuePosition(run.id)),
      outcome: endMessage(run, settings.galleryDlPath) ?? null,
      // Settings travel over the network to the phone, so a proxy password or header in them is masked.
      settings: settingsRows(run).map(([term, value]) => [term, maskSecrets(value)]),
      log: lines.length > 0 ? maskSecrets(lines.join("\n")).split("\n") : [],
      now: Date.now(),
    },
  };
});

/** Only the settings a phone may change are sent to it, never a path on the PC. */
const onSettings = read("The PC's settings couldn't be read.", async () => {
  const [settings, offline] = await Promise.all([getSettings(), getOfflineSettings()]);
  const { cookies, defaultMedia, historyRetention, concurrency, schedule } = settings;
  const { enabled, quality, phoneBudgetMB, pcCacheMB, onlyWhenPluggedIn, gpuAllVideos } = offline;
  // Drive is experimental: if it can't be read, the rest of the settings still have to load.
  const drive = await phoneDriveView().catch((error: unknown) => {
    console.error("grabberX: could not read Google Drive for a phone.", error);
    return undefined;
  });
  return {
    body: {
      ok: true,
      settings: { cookies, defaultMedia, historyRetention, concurrency, schedule },
      offline: { enabled, quality, phoneBudgetMB, pcCacheMB, onlyWhenPluggedIn, gpuAllVideos },
      drive,
    },
  };
});

/** What the PC's List view says about each account, which the files themselves don't. */
async function accountStates() {
  const [accounts, runs, { pausedAccounts }] = await Promise.all([listAccounts(), listRuns(Number.MAX_SAFE_INTEGER), getSettings()]);
  await runQueue.whenReady();
  const active = runQueue.list();
  const history = groupRunsByFolder(runs);
  const paused = new Set(pausedAccounts.map((name) => name.toLowerCase()));
  return accounts.map((account) => {
    const { folder, upToDate, lastRunFailed, lastRunAt } = enrichLibraryEntry(account, history.get(folderKey(account.folder)) ?? [], active);
    return {
      folder,
      upToDate: upToDate === true,
      lastRunFailed: lastRunFailed === true,
      ...(lastRunAt ? { lastRunAt } : {}),
      paused: paused.has(folder.toLowerCase()),
    };
  });
}

const onAccount = read("That account couldn't be read.", async (url) => {
  // Without a name: every account, for the phone's list.
  if (!url.searchParams.has("account")) return { body: { ok: true, accounts: await accountStates() } };
  const account = url.searchParams.get("account");
  if (!isGalleryAccount(account)) return { status: 400, body: { ok: false, error: "That account doesn't exist." } };
  const { mediaRoot, pausedAccounts } = await getSettings();
  try {
    await resolveMediaPath(mediaRoot, account, "");
  } catch (error) {
    if (error instanceof MediaPathError) return { status: 404, body: { ok: false, error: "That account doesn't exist." } };
    throw error;
  }
  const paused = pausedAccounts.some((name) => name.toLowerCase() === account.toLowerCase());
  return { body: { ok: true, account, paused } };
});

async function onDownloadStart(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireWriteAccess(req, res).ok) return;

  const raw = await readBody(req, MAX_DOWNLOAD_BODY_BYTES);
  if (raw === null) return json(res, 413, { ok: false, error: "That request was too large." });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(res, 400, { ok: false, error: "That request wasn't valid." });
  }

  const parsed = remoteDownloadRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json(res, 400, { ok: false, error: parsed.error.issues[0]?.message ?? "That request wasn't valid." });
  }

  let specInput: unknown;
  try {
    const settings = await getSettings();
    if (parsed.data.mode === "run") {
      specInput = parsed.data.spec;
    } else if (parsed.data.mode === "account") {
      specInput = {
        ...createDefaultSpec(settings),
        site: parsed.data.site ?? "x",
        account: parsed.data.account,
        media: KIND_TO_MEDIA[parsed.data.kind],
        simulate: false,
      };
    } else if (parsed.data.mode === "link") {
      specInput = {
        ...createDefaultSpec(settings),
        site: "url",
        account: parsed.data.url,
        media: KIND_TO_MEDIA[parsed.data.kind],
        simulate: false,
      };
    } else {
      const post = parseXPostUrl(parsed.data.url);
      if (!post) {
        return json(res, 400, { ok: false, error: "Paste a valid X post link like https://x.com/username/status/123456." });
      }
      specInput = {
        site: "x",
        account: post.handle,
        postId: post.postId,
        media: "all",
        layout: { kind: "byType" },
        simulate: false,
        advanced: { ...DEFAULT_ADVANCED, cookies: { ...settings.cookies } },
      };
    }
  } catch (error) {
    console.error("grabberX: could not read settings for a remote download.", error);
    return json(res, 500, { ok: false, error: "The download couldn't be started." });
  }

  try {
    const validated = await prepareNewRunSpec(specInput);
    if (!validated.ok) return json(res, 400, { ok: false, error: validated.error });
    const run = await runQueue.enqueue(validated.spec, { remote: true });
    const position = runQueue.queuePosition(run.id);
    return json(res, 200, { ok: true, runId: run.id, position, run: summarizeMobileRun(run, position) });
  } catch (error) {
    console.error("grabberX: could not queue a remote download.", error);
    return json(res, 500, { ok: false, error: "The download couldn't be started." });
  }
}

async function onDownloadHint(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const query = new URL(req.url ?? "/", "http://gateway.invalid").searchParams;
  const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";
  const parsed = accountHintInput.safeParse({
    site: query.get("site") ?? undefined,
    account: query.get("account") ?? "",
    folder: query.get("folder") || undefined,
  });
  if (!parsed.success) return json(res, 200, { ok: true, hint: { kind: "empty" } }, {}, headOnly);
  try {
    json(res, 200, { ok: true, hint: await getAccountHint(parsed.data) }, {}, headOnly);
  } catch (error) {
    console.error("grabberX: could not inspect the account for a phone.", error);
    json(res, 200, { ok: true, hint: { kind: "empty" } }, {}, headOnly);
  }
}

async function onDownloadStop(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireWriteAccess(req, res).ok) return;

  const raw = await readBody(req, MAX_BODY_BYTES);
  if (raw === null) return json(res, 413, { ok: false, error: "That request was too large." });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(res, 400, { ok: false, error: "That request wasn't valid." });
  }

  const parsed = remoteStopRequestSchema.safeParse(body);
  if (!parsed.success || !isValidRunId(parsed.data.runId)) {
    return json(res, 400, { ok: false, error: "That run doesn't exist." });
  }

  const runId = parsed.data.runId;
  await runQueue.whenReady();
  const run = runQueue.get(runId) ?? (await getRun(runId));
  if (!run) return json(res, 404, { ok: false, error: "That run doesn't exist." });
  if (run.remote !== true) {
    return json(res, 403, { ok: false, error: "Phones can only stop downloads started from a phone." });
  }

  try {
    const stopped = await runQueue.stop(runId);
    if (!stopped) return json(res, 409, { ok: false, error: "That run is no longer active." });
    return json(res, 200, { ok: true });
  } catch (error) {
    console.error("grabberX: could not stop a remote download.", error);
    return json(res, 500, { ok: false, error: "The run couldn't be stopped." });
  }
}

async function onOfflineIndex(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  const parsedUrl = new URL(req.url ?? "/m/api/offline/index", "http://127.0.0.1");
  const since = parsedUrl.searchParams.get("since");
  const rawMatch = req.headers["if-none-match"];
  const ifNoneMatch = Array.isArray(rawMatch) ? rawMatch[0] : rawMatch;
  const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";

  try {
    const result = await buildOfflineIndex({ ifNoneMatch, since });
    if (result.notModified) {
      res.writeHead(304, { ...securityHeaders(), etag: result.etag, "cache-control": "no-cache" });
      res.end();
      return;
    }
    json(res, 200, result.payload, { etag: result.etag, "cache-control": "no-cache" }, headOnly);
  } catch (error) {
    console.error("grabberX: could not build the offline library index.", error);
    json(res, 500, { ok: false, error: "The library index couldn't be read." });
  }
}

/** What the phone should keep, newest first, and which copies the PC has made. It only reads; the PC does the work. */
async function onOfflinePlan(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  const parsedUrl = new URL(req.url ?? "/m/api/offline/plan", "http://127.0.0.1");
  const sinceParam = parsedUrl.searchParams.get("since");
  const since = sinceParam !== null && /^\d{1,12}$/.test(sinceParam) ? Number(sinceParam) : null;
  const epoch = parsedUrl.searchParams.get("epoch");
  const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";

  try {
    const settings = await getOfflineSettings();
    const plan = await getOfflineEngine().getPlan(settings, since, epoch);
    json(res, 200, plan, {}, headOnly);
  } catch (error) {
    console.error("grabberX: could not build the offline plan.", error);
    json(res, 500, { ok: false, error: "The offline plan couldn't be built." });
  }
}

async function onOfflineThumb(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }

  const parsedUrl = new URL(req.url ?? "/m/api/offline/thumb", "http://127.0.0.1");
  const account = parsedUrl.searchParams.get("account") ?? "";
  const relPath = parsedUrl.searchParams.get("path") ?? "";
  const versionParam = parsedUrl.searchParams.get("v");
  const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";

  const offlineSettings = await getOfflineSettings();
  if (!offlineSettings.enabled) {
    return json(res, 403, { ok: false, error: "Offline browsing is turned off on the PC." });
  }
  if (!account || !isAccountIncluded(offlineSettings, account)) {
    return json(res, 403, { ok: false, error: "That account isn't included in offline browsing." });
  }

  let file: Awaited<ReturnType<typeof statMediaFile>>;
  try {
    file = await statMediaFile(account, relPath);
  } catch (error) {
    if (error instanceof MediaPathError) return json(res, error.status, { ok: false, error: error.message });
    console.error("grabberX: could not read a file for an offline thumbnail.", error);
    return json(res, 500, { ok: false, error: "That file couldn't be read." });
  }

  const kind = mediaKindOf(file.name);
  if (!kind) return json(res, 400, { ok: false, error: "That isn't a media file." });
  if (!isKindIncluded(offlineSettings, kind)) {
    return json(res, 403, { ok: false, error: "That media type isn't included in offline browsing." });
  }

  const etag = etagOf(file.info);
  const versioned = versionParam === etag.replaceAll('"', "");
  const cacheHeaders = {
    etag,
    "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
    "last-modified": file.info.mtime.toUTCString(),
  };

  const rawMatch = req.headers["if-none-match"];
  const ifNoneMatch = Array.isArray(rawMatch) ? rawMatch[0] : rawMatch;
  if (ifNoneMatch === etag) {
    res.writeHead(304, { ...securityHeaders(), ...cacheHeaders });
    res.end();
    return;
  }

  try {
    const outcome = await getOfflineThumbnail(file.full, kind, file.info);
    if (outcome.status === "unavailable") {
      return json(
        res,
        outcome.fallback === "canvas" ? 501 : 404,
        {
          ok: false,
          fallback: outcome.fallback,
          error: outcome.fallback === "canvas" ? "Thumbnails are unavailable on this PC." : "No video thumbnail available.",
        },
        { "x-offline-thumb-fallback": outcome.fallback },
      );
    }

    res.writeHead(200, {
      ...securityHeaders(),
      ...cacheHeaders,
      "content-type": "image/webp",
      "content-length": String(outcome.bytes.length),
    });
    if (headOnly) {
      res.end();
      return;
    }
    res.end(outcome.bytes);
  } catch (error) {
    console.error("grabberX: could not generate an offline thumbnail.", error);
    json(res, 500, { ok: false, error: "That thumbnail couldn't be built." });
  }
}

const onSmooth = read("The processed videos couldn't be read.", async () => ({ body: { ok: true, library: await smoothLibrary() } }));

/** A phone's choices on top of the PC's Motion settings, at no more frames than the phone set for slow motion. */
function describeForPhone(ask: PhoneSmoothAsk, speed: number) {
  return describeSmooth(ask.account, ask.path, screenRateOf(ask.screen), true, speed, {
    adjust: (saved) => phoneSmoothSettings(saved, ask),
    maxFps: phoneSpeedLimit(ask),
  });
}

const NOT_ASKABLE = "That request wasn't valid.";

const onSmoothInfo = read("Smooth motion couldn't be checked.", async (url) => {
  const ask = phoneSmoothSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!ask.success) return { status: 400, body: { ok: false, error: NOT_ASKABLE } };
  const described = await describeForPhone(ask.data, speedOf(url.searchParams.get("speed")));
  if (described.kind === "error") return { status: described.status, body: { ok: false, error: described.error } };
  if (described.kind === "unneeded") return { body: { ok: true, needed: false } };
  const { work, settings } = described;
  const copy = await findCopy(work.base, work.fps, settings.target === "screen" && work.plan.speed === 1);
  const info: PhoneSmoothInfo = {
    ok: true,
    needed: true,
    duration: work.plan.duration,
    saved: copy?.key ?? null,
    ai: copy || isLiveEngine(settings.engine) ? null : { ready: aiEngineReady(), item: jobItem(work.key) },
  };
  return { body: info };
});

/**
 * The user's own LSFG shaders, translated for a phone. `?bundle=1` sends them; without it, only which ones there are,
 * so a phone that holds the same ones downloads nothing.
 */
async function onSmoothLsfg(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!authorizeSession(readSessionCookie(req.headers.cookie), peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";
  try {
    const dll = findLosslessDll((await getSmoothSettings()).lsfgDll);
    if (dll === null) return json(res, 404, { ok: false, error: "Lossless Scaling wasn't found on the PC." }, {}, headOnly);
    const bundle = await lsfgShaderBundle(dll);
    if (new URL(req.url ?? "/", "http://gateway.invalid").searchParams.get("bundle") !== "1") return json(res, 200, { ok: true, id: bundle.id }, {}, headOnly);
    const { size } = await stat(bundle.path);
    serveFileRange(req, res, { path: bundle.path, size, contentType: "application/octet-stream" }, { "cache-control": "no-store" }, headOnly);
  } catch (error) {
    console.error("grabberX: could not prepare LSFG for a phone.", error);
    json(res, 500, { ok: false, error: "The PC couldn't prepare LSFG for this phone." }, {}, headOnly);
  }
}

async function onSmoothStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!authorizeSession(readSessionCookie(req.headers.cookie), peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  // A HEAD must not set the graphics card to work.
  if ((req.method ?? "GET").toUpperCase() === "HEAD") {
    res.writeHead(200, { ...securityHeaders(), "content-type": "video/mp4" });
    res.end();
    return;
  }
  const gone = new AbortController();
  // Closing after the last byte is the normal end, and must not count as the phone hanging up.
  res.once("close", () => {
    if (!res.writableFinished) gone.abort();
  });

  const params = new URL(req.url ?? "/", "http://gateway.invalid").searchParams;
  const ask = phoneSmoothSchema.safeParse(Object.fromEntries(params));
  if (!ask.success) return json(res, 400, { ok: false, error: NOT_ASKABLE });
  try {
    const described = await describeForPhone(ask.data, speedOf(params.get("speed")));
    if (described.kind === "error") return json(res, described.status, { ok: false, error: described.error });
    if (described.kind === "unneeded") return json(res, 409, { ok: false, error: "That video doesn't need smoothing." });
    const { work, settings } = described;
    if (!isLiveEngine(settings.engine)) return json(res, 409, { ok: false, error: "That video has to be processed first." });
    const libs = toolsDirFor(work.settings);
    if (libs === null) return json(res, 501, { ok: false, error: "Smooth motion isn't available in this build." });
    const copy = await findCopy(work.base, work.fps, settings.target === "screen" && work.plan.speed === 1);
    // A phone's video is always kept at 1×, whatever the PC keeps of its own, and never at another speed.
    const live = await openLiveSmooth(libs, work, Number(params.get("start")) || 0, !copy && work.plan.speed === 1, gone.signal);
    if (live === null) return;
    res.writeHead(200, { ...securityHeaders(), "content-type": "video/mp4", "cache-control": "no-store" });
    // `pipeline` stops the work when the phone goes away mid-video.
    pipeline(live.body, res, () => {});
  } catch (error) {
    console.error("grabberX: smooth motion didn't start for a phone.", error);
    if (res.headersSent) res.destroy();
    else json(res, 500, { ok: false, error: "Smooth motion couldn't run on this video." });
  }
}

// Changes nothing in the library, so no switch: any paired phone may ask, as any may ask for a thumbnail.
async function onSmoothMake(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireWriteAccess(req, res, () => true).ok) return;
  const raw = await readBody(req, PHONE_ACT_BODY_BYTES);
  if (raw === null) return json(res, 413, { ok: false, error: "That request was too large." });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(res, 400, { ok: false, error: NOT_ASKABLE });
  }
  const ask = phoneSmoothSchema.safeParse(body);
  if (!ask.success) return json(res, 400, { ok: false, error: NOT_ASKABLE });
  try {
    const described = await describeForPhone(ask.data, 1);
    if (described.kind === "error") return json(res, described.status, { ok: false, error: described.error });
    if (described.kind === "ready") {
      if (!isLiveEngine(described.settings.engine) && !aiEngineReady()) {
        return json(res, 409, { ok: false, error: "Set up the AI engine on the PC first, under Settings, then Motion." });
      }
      enqueue(described.work, true);
    }
    json(res, 200, { ok: true });
  } catch (error) {
    console.error("grabberX: a video couldn't be queued for a phone.", error);
    json(res, 500, { ok: false, error: "That video couldn't be queued." });
  }
}

async function onSmoothFile(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!authorizeSession(readSessionCookie(req.headers.cookie), peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }
  const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";
  const key = new URL(req.url ?? "/", "http://gateway.invalid").searchParams.get("key") ?? "";
  if (!isCopyKey(key)) return json(res, 400, { ok: false, error: "That video isn't listed." }, {}, headOnly);
  const path = copyPath(key);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return json(res, 404, { ok: false, error: "That video is no longer saved." }, {}, headOnly);
  // Watching it keeps it from being the next one cleared.
  void touchCopy(key).catch(() => {});
  serveFileRange(req, res, { path, size: info.size, contentType: "video/mp4" }, { "cache-control": "no-store" }, headOnly);
}

interface ServedFile {
  path: string;
  size: number;
  contentType: string;
}

function serveFileRange(
  req: IncomingMessage,
  res: ServerResponse,
  served: ServedFile,
  cacheHeaders: Record<string, string>,
  headOnly: boolean,
): void {
  const rawRange = req.headers.range;
  const rangeHeader = Array.isArray(rawRange) ? rawRange[0] ?? null : rawRange ?? null;
  const range = parseRange(rangeHeader, served.size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...securityHeaders(), ...cacheHeaders, "content-range": `bytes */${served.size}` });
    res.end();
    return;
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, served.size - 1);
  const length = served.size === 0 ? 0 : end - start + 1;
  res.writeHead(range ? 206 : 200, {
    ...securityHeaders(),
    ...cacheHeaders,
    "content-type": served.contentType,
    "accept-ranges": "bytes",
    "content-length": String(length),
    ...(range ? { "content-range": `bytes ${start}-${end}/${served.size}` } : {}),
  });

  if (headOnly || served.size === 0) {
    res.end();
    return;
  }

  const stream = createReadStream(served.path, { start, end });
  res.on("close", () => stream.destroy());
  stream.on("error", () => {
    if (!res.headersSent) json(res, 500, { ok: false, error: "That offline copy couldn't be read." });
    else res.destroy();
  });
  stream.pipe(res);
}

async function onOfflineFile(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readSessionCookie(req.headers.cookie);
  if (!authorizeSession(token, peerOf(req))) {
    return json(res, 401, { ok: false, error: "Pair this phone from grabberX on the PC first." });
  }

  const parsedUrl = new URL(req.url ?? "/m/api/offline/file", "http://127.0.0.1");
  const account = parsedUrl.searchParams.get("account") ?? "";
  const relPath = parsedUrl.searchParams.get("path") ?? "";
  const versionParam = parsedUrl.searchParams.get("v");
  const headOnly = (req.method ?? "GET").toUpperCase() === "HEAD";

  const offlineSettings = await getOfflineSettings();
  if (!offlineSettings.enabled) {
    return json(res, 403, { ok: false, error: "Offline browsing is turned off on the PC." });
  }
  if (!account || !isAccountIncluded(offlineSettings, account)) {
    return json(res, 403, { ok: false, error: "That account isn't included in offline browsing." });
  }

  let file: Awaited<ReturnType<typeof statMediaFile>>;
  try {
    file = await statMediaFile(account, relPath);
  } catch (error) {
    if (error instanceof MediaPathError) return json(res, error.status, { ok: false, error: error.message });
    console.error("grabberX: could not read a file for an offline copy.", error);
    return json(res, 500, { ok: false, error: "That file couldn't be read." });
  }

  const kind = mediaKindOf(file.name);
  if (!kind) return json(res, 400, { ok: false, error: "That isn't a media file." });
  if (!isKindIncluded(offlineSettings, kind)) {
    return json(res, 403, { ok: false, error: "Offline copies are turned off for this media type." });
  }
  if (!(await isFileInOfflineSelection(account, relPath, offlineSettings))) {
    return json(res, 403, { ok: false, error: "That file isn't included in your offline selection." });
  }

  const fileV = etagOf(file.info).replaceAll('"', "");
  const preset = offlinePresetId(kind, offlineSettings.quality);
  const etag = `"${fileV}-${preset}"`;
  const versioned = versionParam === fileV;
  const cacheHeaders = {
    etag,
    "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
    "last-modified": file.info.mtime.toUTCString(),
  };

  try {
    const engine = getOfflineEngine();
    await engine.ready();
    const ref = { account, path: relPath, v: fileV, kind };
    const copy = engine.lookup(ref, offlineSettings.quality);
    if (!copy) {
      if (engine.isFailed(ref, offlineSettings.quality)) {
        const noFfmpeg = kind === "video" && engine.ffmpegMissing;
        return json(
          res,
          noFfmpeg ? 501 : 422,
          {
            ok: false,
            unavailable: true,
            error: noFfmpeg ? "This PC has no video converter, so videos cannot be prepared for offline use." : "The PC couldn't make an offline copy of this file.",
          },
          {},
          headOnly,
        );
      }
      // The phone asks for ready copies only, so this is a race with a change on the PC. Make this file next.
      engine.prioritize(`${account}/${relPath}`);
      return json(
        res,
        202,
        { ok: false, preparing: true, paused: engine.pause(), retryAfter: 5 },
        { "retry-after": "5" },
        headOnly,
      );
    }

    const rawMatch = req.headers["if-none-match"];
    const ifNoneMatch = Array.isArray(rawMatch) ? rawMatch[0] : rawMatch;
    if (ifNoneMatch === etag) {
      res.writeHead(304, { ...securityHeaders(), ...cacheHeaders });
      res.end();
      return;
    }

    // A copy of kind "pass" is the original file itself: it was already small and playable, so nothing was written.
    const served: ServedFile =
      copy.kind === "pass"
        ? { path: file.full, size: file.info.size, contentType: copy.contentType }
        : { path: copy.path!, size: copy.size, contentType: copy.contentType };
    serveFileRange(req, res, served, cacheHeaders, headOnly);
  } catch (error) {
    console.error("grabberX: could not serve an offline copy.", error);
    json(res, 500, { ok: false, error: "That offline copy couldn't be built." });
  }
}

async function sendMedia(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { searchParams } = new URL(req.url ?? "/api/media", "http://127.0.0.1");
  const { status, headers, body } = await mediaAnswer(searchParams, {
    range: req.headers.range ?? null,
    ifNoneMatch: req.headers["if-none-match"] ?? null,
  });
  // A phone scrolling past a tile hangs up before the file is found (or resets an HTTP/2 stream).
  const gone = res.destroyed || res.writableEnded;
  const sendsBody = !gone && req.method !== "HEAD";
  if (body?.kind === "stream" && !sendsBody) void body.stream.cancel().catch(() => {});
  if (gone) return;
  res.writeHead(status, { ...headers, ...securityHeaders() });
  if (!sendsBody || body === null) {
    res.end();
    return;
  }
  if (body.kind === "bytes") {
    res.end(body.bytes);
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
export function serveMobileMedia(req: IncomingMessage, res: ServerResponse): void {
  void sendMedia(req, res).catch((error: unknown) => {
    console.error("grabberX: could not send a media file to a phone.", error);
    if (res.headersSent) res.destroy();
    else json(res, 500, { ok: false, error: "That file couldn't be read." });
  });
}

export function createMobileHooks(): GatewayHooks {
  return {
    authorize: (token, ip) => authorizeSession(token, ip),
    canDownload: (token) => canDeviceDownload(token),
    canFavorite: (token) => canDeviceFavorite(token),
    onFavoritesAccess: (req, res) => void onFavoritesAccess(req, res),
    onFavoritesSet: (req, res) => void onFavoritesSet(req, res),
    onAccess: (req, res) => void onAccess(req, res),
    onHistory: (req, res) => void onHistory(req, res),
    onRun: (req, res) => void onRun(req, res),
    onSettings: (req, res) => void onSettings(req, res),
    onAccount: (req, res) => void onAccount(req, res),
    onAct: (req, res) => void onAct(req, res),
    onPair: (req, res) => void onPair(req, res),
    onLogout: (req, res) => void onLogout(req, res),
    onDownloadsStatus: (req, res) => void onDownloadsStatus(req, res),
    onDownloadHint: (req, res) => void onDownloadHint(req, res),
    onDownloadStart: (req, res) => void onDownloadStart(req, res),
    onDownloadStop: (req, res) => void onDownloadStop(req, res),
    onOfflineIndex: (req, res) => void onOfflineIndex(req, res),
    onOfflinePlan: (req, res) => void onOfflinePlan(req, res),
    onOfflineThumb: (req, res) => void onOfflineThumb(req, res),
    onOfflineFile: (req, res) => void onOfflineFile(req, res),
    onSmooth: (req, res) => void onSmooth(req, res),
    onSmoothFile: (req, res) => void onSmoothFile(req, res),
    onSmoothInfo: (req, res) => void onSmoothInfo(req, res),
    onSmoothStream: (req, res) => void onSmoothStream(req, res),
    onSmoothMake: (req, res) => void onSmoothMake(req, res),
    onSmoothLsfg: (req, res) => void onSmoothLsfg(req, res),
  };
}
