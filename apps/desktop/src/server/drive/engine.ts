import "server-only";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { isDriveSyncableFile } from "@grabberx/shared/lib/drive";
import type { DriveAccountStatus, DriveFileEntry, DriveSettings, DriveStatus, DriveSyncState, DriveWorking } from "@grabberx/shared/lib/drive";
import { isSealedItem, plainFacts } from "@grabberx/shared/lib/drive-remote";
import type { DriveRemoteItem } from "@grabberx/shared/lib/drive-remote";
import { formatCount } from "@grabberx/shared/lib/format";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import type { MediaFile } from "@grabberx/shared/lib/media-types";
import { cancelDriveSignIn, getDriveAuthPublic } from "@/server/drive/auth";
import { driveCacheUse } from "@/server/drive/cache";
import {
  clearPendingDriveRename,
  getPendingDriveRenames,
  listDriveAccountFiles,
  listDriveAccounts,
  recordDriveUploadedFile,
  replaceDriveAccountFiles,
  retainDriveAccounts,
} from "@/server/drive/catalog";
import {
  createDriveFolder,
  DriveApiError,
  findOrCreateDriveFolder,
  isDriveFolderMime,
  listDriveFolderChildren,
  renameDriveFolder,
  setDriveProperties,
  stopsThePass,
  SINGLE_REQUEST_BYTES,
  uploadDriveFile,
  verifyDriveFolder,
} from "@/server/drive/client";
import { BLOCK_BYTES } from "@/server/drive/crypto";
import type { DriveKey } from "@/server/drive/crypto";
import { getDriveKeyStatus, loadDriveKeyring } from "@/server/drive/keys";
import type { DriveKeyring } from "@/server/drive/keys";
import {
  newSealedSeed,
  openSealedFile,
  openSealedFolder,
  SEALED_THUMB_SIZE,
  sealedFileUpload,
  sealedFolderName,
  sealedFolderProperties,
} from "@/server/drive/sealed";
import { applyDriveRemovals } from "@/server/drive/removals";
import type { SealedSeed } from "@/server/drive/sealed";
import { driveKeepProgress, keepDriveAccountsNow } from "@/server/drive/keep";
import { getDriveSettings, saveDriveRootFolderId } from "@/server/drive/settings";
import { findUploadSession, forgetUploadSession, saveUploadSession } from "@/server/drive/upload-sessions";
import { mimeTypeOf, parseRelativePath } from "@/server/media";
import { completeVideoDurations } from "@/server/media-index";
import { isGalleryDlRunActive } from "@/server/offline/thumbs";
import { isMediaName, walkMedia } from "@/server/offline/walk";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { mapLimit, room } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, getSettings } from "@/server/store";
import { cachedThumbnail, getThumbnail, readDimensions } from "@/server/thumbs";
import { captureVideoPoster, findFfmpeg } from "@/server/video-poster";
import { folderChanges } from "@/server/warm-signal";

const PERIODIC_SYNC_MS = 5 * 60 * 1000;
const BASE_BACKOFF_MS = 15_000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const PAUSE_RECHECK_MS = 4_000;
const STORAGE_FULL_RECHECK_MS = 60 * 60 * 1000;
/** Files sent in chunks are held to this many at once: each keeps a whole chunk in memory and can fill the line alone. */
const LARGE_UPLOADS_AT_ONCE = 2;
/** A small file is in memory whole while it is sent, so the ones on their way are held to this much together. */
const SMALL_UPLOADS_BYTES = 96 * 1024 * 1024;
/** Pictures of videos made at once for their previews: each is an ffmpeg of its own. */
const POSTERS_AT_ONCE = 3;
/** After "too many requests" fewer files go at once, but never fewer than this because of it. */
const LEAST_SLOWED_UPLOADS = 4;
/** Folders listed at once. Most of a listing is waiting for Google's answer. */
const ACCOUNTS_LISTED_AT_ONCE = 6;
const SUBFOLDERS_LISTED_AT_ONCE = 3;
/** A run of failures this long means Drive itself is in trouble, not one file. */
const MAX_FAILURES_IN_A_ROW = 5;

const countFiles = (count: number) => (count === 1 ? "1 file" : `${formatCount(count)} files`);

const isLarge = (file: MediaFile) => file.size > SINGLE_REQUEST_BYTES;

interface LocalMediaFile extends MediaFile {
  /** Account-relative. */
  path: string;
  full: string;
  folder: { relFolder: string; dir: string; files: MediaFile[] };
}

/** One local account's media, newest first so recent files land on Drive first. */
async function scanLocalAccountMedia(accountDir: string): Promise<LocalMediaFile[]> {
  const files = (await walkMedia(accountDir)).flatMap((folder) =>
    folder.files.map((file) => ({
      ...file,
      path: folder.relFolder ? `${folder.relFolder}/${file.name}` : file.name,
      full: join(folder.dir, file.name),
      folder,
    })),
  );
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The catalog entry of one file on Drive, or null when it isn't a media file or an encrypted one can't be opened. */
function driveEntry(account: string, child: DriveRemoteItem, prefix: string, keyring: DriveKeyring): DriveFileEntry | null {
  const sealed = isSealedItem(child) ? openSealedFile(child, keyring) : undefined;
  if (sealed === "locked" || sealed === null) return null;
  const properties = child.appProperties ?? {};
  let path: string;
  try {
    path = parseRelativePath(sealed ? sealed.path : properties.gatherPath || `${prefix}${child.name}`).join("/");
  } catch {
    return null;
  }
  const name = sealed ? path.slice(path.lastIndexOf("/") + 1) : child.name;
  const kind = isDriveSyncableFile(name) ? mediaKindOf(name) : null;
  if (!kind) return null;

  const facts = sealed ?? plainFacts(child);
  const { size, mtimeMs, width, height, duration } = facts;
  return {
    fileId: child.id,
    account,
    path,
    name,
    size,
    mtimeMs,
    kind,
    ...(width && height ? { width, height } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(sealed ? { sealed: sealed.sealed } : child.thumbnailLink ? { thumbnailLink: child.thumbnailLink } : {}),
    syncedAt: Date.now(),
  };
}

async function listDriveTree(
  account: string,
  folderId: string,
  prefix: string,
  keyring: DriveKeyring,
  signal: AbortSignal,
): Promise<DriveFileEntry[]> {
  const found: DriveFileEntry[] = [];
  const subfolders: DriveRemoteItem[] = [];
  for (const child of await listDriveFolderChildren(folderId, signal)) {
    if (isDriveFolderMime(child.mimeType)) {
      if (isMediaName(child.name)) subfolders.push(child);
      continue;
    }
    const entry = driveEntry(account, child, prefix, keyring);
    if (entry) found.push(entry);
  }
  const inside = await mapLimit(subfolders, SUBFOLDERS_LISTED_AT_ONCE, (child) =>
    listDriveTree(account, child.id, `${prefix}${child.name}/`, keyring, signal),
  );
  return found.concat(...inside);
}

interface SealedFolder {
  id: string;
  key: DriveKey;
  properties: Record<string, string>;
}

/** One account on Drive: a plain folder under its own name, encrypted folders, or both. */
interface RemoteAccount {
  name: string;
  plainId: string | null;
  sealed: SealedFolder[];
}

/** The account folders under the root folder by lowercase account name, and how many couldn't be opened. */
function remoteAccountsOf(children: readonly DriveRemoteItem[], keyring: DriveKeyring) {
  const accounts = new Map<string, RemoteAccount>();
  let locked = 0;
  const usable = (name: string) => isValidFolderName(name) && !isReserved(name);
  const accountOf = (name: string): RemoteAccount => {
    const key = name.toLowerCase();
    const account = accounts.get(key) ?? { name, plainId: null, sealed: [] };
    accounts.set(key, account);
    return account;
  };

  for (const child of children) {
    if (!isDriveFolderMime(child.mimeType)) continue;
    if (!isSealedItem(child)) {
      if (usable(child.name)) accountOf(child.name).plainId = child.id;
      continue;
    }
    const opened = openSealedFolder(child, keyring);
    if (opened === "locked") locked += 1;
    else if (opened && usable(opened.account)) {
      accountOf(opened.account).sealed.push({ id: child.id, key: opened.key, properties: child.appProperties ?? {} });
    }
  }
  return { accounts, locked };
}

/** What Drive can't work out from an encrypted copy: the preview and, for a picture, its size. */
const posterRoom = room(POSTERS_AT_ONCE);

async function previewOf(file: LocalMediaFile): Promise<{ thumbnail: Buffer | null; dimensions?: [number, number]; seconds?: number }> {
  const info = { size: file.size, mtimeMs: file.mtimeMs };
  try {
    if (file.kind === "image") {
      return {
        thumbnail: await getThumbnail(file.full, SEALED_THUMB_SIZE, info, "idle"),
        dimensions: (await readDimensions(file.full)) ?? undefined,
      };
    }
    const cached = await cachedThumbnail(file.full, SEALED_THUMB_SIZE, info);
    if (cached) return { thumbnail: cached };
    const ffmpeg = await findFfmpeg();
    const poster = ffmpeg ? await posterRoom(1, () => captureVideoPoster(ffmpeg, file.full, info)) : null;
    return { thumbnail: await cachedThumbnail(file.full, SEALED_THUMB_SIZE, info), seconds: poster?.seconds ?? undefined };
  } catch (error) {
    // A file without a preview is still worth backing up.
    console.warn(`grabberX: no Drive preview for ${file.name}.`, error);
    return { thumbnail: null };
  }
}

interface Pass {
  signal: AbortSignal;
  settings: DriveSettings;
  keyring: DriveKeyring;
  /** Encrypts new uploads; null for plain ones, or while encryption waits for a key. */
  sealKey: DriveKey | null;
  rootFolderId: string;
  mediaRoot: string;
  remote: Map<string, RemoteAccount>;
  failuresInARow: number;
}

/** A pending upload of one local file into a Drive folder. */
interface Upload {
  account: string;
  file: LocalMediaFile;
  parentId: string;
  dimensions?: [number, number];
  duration?: number;
  onProgress: (sent: number, total: number) => void;
}

const uploadId = (account: string, file: LocalMediaFile) =>
  `${account.toLowerCase()}/${file.path}|${file.size}|${Math.floor(file.mtimeMs)}`;

export class DriveSyncEngine {
  private started = false;
  private running: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = BASE_BACKOFF_MS;
  private state: DriveSyncState = "disabled";
  private working: DriveWorking | null = null;
  private lastSyncedAt: number | null = null;
  private retryAt: number | null = null;
  private error: string | null = null;
  private accountStatuses = new Map<string, DriveAccountStatus>();
  private failedUploads = new Set<string>();
  private lockedFolders = 0;
  /** Files at once that Google has put up with lately. Without a limit until it says there were too many. */
  private pace = Infinity;
  /** Files at once in the last account that had any to send. */
  private sentAtOnce = 0;

  /** New files are picked up soon, but never ahead of a backoff or while downloads hold the uploads. */
  private readonly onFolderChanged = () => {
    if (!this.running && this.retryAt === null && this.state !== "paused") this.schedule(1500);
  };

  async start(): Promise<void> {
    if (this.started) return;
    if (!(await getDriveSettings()).enabled) {
      this.state = "disabled";
      return;
    }
    this.listen();
    this.schedule(500);
  }

  async stop(): Promise<void> {
    this.started = false;
    folderChanges.off("changed", this.onFolderChanged);
    this.clearTimer();
    this.abort?.abort();
    cancelDriveSignIn();
    await this.running?.catch(() => {});
    this.working = null;
    this.state = "disabled";
  }

  /** Called when settings change (enable/disable/accounts) or sign-in completes. */
  async reload(): Promise<void> {
    if (!(await getDriveSettings()).enabled) {
      await this.stop();
      return;
    }
    this.listen();
    this.resetBackoff();
    this.pace = Infinity;
    this.lockedFolders = 0;
    // Abort any running pass so newly deselected accounts stop promptly, then start fresh.
    this.abort?.abort();
    await this.running?.catch(() => {});
    this.schedule(50);
  }

  /** Keeps in-memory status aligned when a local account folder is renamed. */
  renameAccountStatus(from: string, to: string): void {
    const existing = this.accountStatuses.get(from.toLowerCase());
    if (!existing) return;
    this.accountStatuses.delete(from.toLowerCase());
    this.accountStatuses.set(to.toLowerCase(), { ...existing, account: to });
  }

  /** Runs a single sync pass right now and awaits its completion (used by "Sync now" and tests). */
  async syncNow(): Promise<DriveStatus> {
    if (!(await getDriveSettings()).enabled) {
      this.state = "disabled";
      return this.status();
    }
    this.clearTimer();
    this.resetBackoff();
    await this.runOnce();
    return this.status();
  }

  private listen(): void {
    if (this.started) return;
    this.started = true;
    folderChanges.on("changed", this.onFolderChanged);
  }

  private resetBackoff(): void {
    this.backoffMs = BASE_BACKOFF_MS;
    this.error = null;
    this.retryAt = null;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number, task: () => void = () => void this.runOnce()): void {
    this.clearTimer();
    if (!this.started) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      task();
    }, delayMs);
    this.timer.unref();
  }

  /** Waits without asking Drive for anything, then runs the pass once no download is active. */
  private waitForDownloads(): void {
    this.state = "paused";
    this.schedule(PAUSE_RECHECK_MS, () => (isGalleryDlRunActive() ? this.waitForDownloads() : void this.runOnce()));
  }

  private runOnce(): Promise<void> {
    if (!this.running) {
      // Made before the pass first waits for anything, so stopping or reloading always reaches it.
      const controller = new AbortController();
      this.abort = controller;
      // At once, so whoever pressed Sync now is shown that it started.
      this.state = "syncing";
      this.running = this.executePass(controller.signal).finally(() => {
        this.running = null;
        this.working = null;
      });
    }
    return this.running;
  }

  private async executePass(signal: AbortSignal): Promise<void> {
    const settings = await getDriveSettings();
    if (!settings.enabled) {
      this.state = "disabled";
      return;
    }
    const auth = await getDriveAuthPublic();
    if (auth.expired) {
      this.state = "expired";
      this.error = "Google sign-in expired.";
      return;
    }
    if (!auth.connected) {
      this.state = "signed_out";
      this.error = null;
      return;
    }
    if (signal.aborted) return;

    this.state = "syncing";
    this.error = null;
    this.retryAt = null;
    try {
      const pass = await this.openPass(settings, signal);
      await this.refreshCatalog(pass);
      if (!signal.aborted && !settings.paused) await applyDriveRemovals(pass.mediaRoot, this.lockedFolders === 0, signal);

      let failedFiles = 0;
      for (const account of settings.accounts) {
        if (signal.aborted) return;
        const failed = await this.uploadAccount(pass, account);
        if (failed === null) return;
        failedFiles += failed;
      }
      if (signal.aborted) return;

      this.backoffMs = BASE_BACKOFF_MS;
      // It went well at this pace, so the next pass tries a faster one.
      this.pace *= 2;
      this.lastSyncedAt = Date.now();
      this.state = failedFiles > 0 ? "error" : "idle";
      this.error = failedFiles > 0 ? `${countFiles(failedFiles)} couldn't be uploaded. grabberX tries again later.` : null;
      this.schedule(PERIODIC_SYNC_MS);
    } catch (caught) {
      if (!signal.aborted) this.fail(caught);
    }
  }

  /** Records why a pass stopped and when to try the next one. */
  private fail(caught: unknown): void {
    const kind = caught instanceof DriveApiError ? caught.kind : "other";
    let state: "expired" | "rate_limited" | "offline" | "error" = "error";
    let delay: number | null = null;
    let accountError: string | undefined;
    this.error = caught instanceof Error ? caught.message : "Google Drive sync failed.";

    if (kind === "auth") state = "expired";
    else if (kind === "storage_full") {
      this.error = "Google Drive is full. Free up space, then press Sync now.";
      accountError = "Drive is full";
      delay = STORAGE_FULL_RECHECK_MS;
    } else {
      if (kind === "rate_limit") {
        state = "rate_limited";
        // Starting again with as many would only be refused again.
        if (this.sentAtOnce > LEAST_SLOWED_UPLOADS) this.pace = Math.max(LEAST_SLOWED_UPLOADS, Math.floor(this.sentAtOnce / 2));
      }
      if (kind === "offline") {
        state = "offline";
        this.error = null;
      }
      delay = Math.min(MAX_BACKOFF_MS, (caught instanceof DriveApiError && caught.retryAfterMs) || this.backoffMs);
      this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    }

    this.state = state;
    for (const account of this.accountStatuses.values()) {
      if (account.state !== "syncing") continue;
      account.state = state;
      if (accountError) account.error = accountError;
    }
    if (delay !== null) {
      this.retryAt = Date.now() + delay;
      this.schedule(delay);
    }
  }

  /** Makes sure the top-level folder exists on Drive, finds the account folders in it and applies local renames. */
  private async openPass(settings: DriveSettings, signal: AbortSignal): Promise<Pass> {
    let rootFolderId = settings.rootFolderId;
    if (!rootFolderId || !(await verifyDriveFolder(rootFolderId, signal))) {
      rootFolderId = await findOrCreateDriveFolder(settings.rootFolderName, undefined, signal);
      await saveDriveRootFolderId(rootFolderId);
    }
    const keyring = await loadDriveKeyring();
    const { accounts: remote, locked } = remoteAccountsOf(await listDriveFolderChildren(rootFolderId, signal), keyring);
    this.lockedFolders = locked;
    // Renamed before anything is scanned, so the old name never comes back as a Drive-only account and its files are
    // not uploaded again.
    await this.applyRenames(remote, signal);
    return {
      signal,
      settings,
      keyring,
      // Encrypted uploads wait until the user has saved the key's recovery code: a backup made with a key that exists
      // only on this PC can't be opened if this PC's disk is lost, which is what the backup is for.
      sealKey: settings.encrypt && keyring.saved ? keyring.active : null,
      rootFolderId,
      mediaRoot: (await getSettings()).mediaRoot,
      remote,
      failuresInARow: 0,
    };
  }

  private async applyRenames(remote: Map<string, RemoteAccount>, signal: AbortSignal): Promise<void> {
    for (const { from, to } of await getPendingDriveRenames()) {
      if (signal.aborted) return;
      const source = remote.get(from.toLowerCase());
      const target = remote.get(to.toLowerCase());
      if (source && (!target || target === source)) {
        if (source.plainId) await renameDriveFolder(source.plainId, to, signal);
        for (const folder of source.sealed) {
          const properties = sealedFolderProperties(folder.key, to);
          // Drive merges properties, so whatever the new record doesn't use has to be cleared.
          const cleared = Object.fromEntries(Object.keys(folder.properties).map((name) => [name, null]));
          await setDriveProperties(folder.id, { ...cleared, ...properties }, signal);
          folder.properties = properties;
        }
        remote.delete(from.toLowerCase());
        remote.set(to.toLowerCase(), { ...source, name: to });
      }
      await clearPendingDriveRename(from);
    }
  }

  /** Lists every account folder on Drive, so Drive-only accounts and files appear in the Library. */
  private async refreshCatalog(pass: Pass): Promise<void> {
    const { remote, keyring, settings } = pass;
    // Once one account can't be listed the pass ends, and a listing still on its way must not replace the catalog
    // after the next pass has added its uploads to it.
    const failed = new AbortController();
    const signal = AbortSignal.any([pass.signal, failed.signal]);
    const selected = new Set(settings.accounts.map((name) => name.toLowerCase()));
    await mapLimit([...remote], ACCOUNTS_LISTED_AT_ONCE, async ([key, account]) => {
      if (signal.aborted) return;
      const folderIds = [account.plainId, ...account.sealed.map((folder) => folder.id)].filter((id) => id !== null);
      const files = (await mapLimit(folderIds, SUBFOLDERS_LISTED_AT_ONCE, (id) => listDriveTree(account.name, id, "", keyring, signal))).flat();
      if (signal.aborted) return;
      // The catalog keeps one copy of a path: the newest file, and of two alike the encrypted one.
      files.sort((a, b) => a.mtimeMs - b.mtimeMs || Number(Boolean(a.sealed)) - Number(Boolean(b.sealed)));
      await replaceDriveAccountFiles(account.name, files);
      if (selected.has(key)) return;
      const count = new Set(files.map((entry) => entry.path)).size;
      this.accountStatuses.set(key, {
        account: account.name,
        state: "synced",
        localFiles: 0,
        uploadedFiles: count,
        remoteOnlyFiles: count,
        pendingUploads: 0,
        lastSyncedAt: Date.now(),
      });
    }).catch((error: unknown) => {
      failed.abort();
      throw error;
    });
    // With a folder that couldn't be opened there is no telling which account is missing.
    if (!signal.aborted && this.lockedFolders === 0) await retainDriveAccounts([...remote.values()].map((account) => account.name));
    // New files of the accounts kept on this PC come down now, without holding up the pass.
    if (!signal.aborted) void keepDriveAccountsNow();
  }

  /** Uploads what this account has and Drive doesn't. Returns how many failed, or null when the pass has to stop. */
  private async uploadAccount(pass: Pass, account: string): Promise<number | null> {
    const { signal, settings, keyring, sealKey } = pass;
    const key = account.toLowerCase();
    const local = await scanLocalAccountMedia(resolveAccountDir(pass.mediaRoot, account));
    // Hidden (locally deleted) entries count when deciding what still needs upload, so a restored file isn't uploaded
    // twice, but not as Drive-only. An encrypted copy whose key is gone can't be read, so it isn't backed up.
    const known = await listDriveAccountFiles(account, { includeHidden: true });
    const sizes = new Map(
      known.filter((entry) => !entry.sealed || keyring.find(entry.sealed.keyId) !== null).map((entry) => [entry.path, entry.size]),
    );
    const localPaths = new Set(local.map((file) => file.path));
    const pending = local.filter((file) => sizes.get(file.path) !== file.size);

    const status: DriveAccountStatus = {
      account,
      state: pending.length > 0 ? "syncing" : "synced",
      localFiles: local.length,
      uploadedFiles: known.length,
      remoteOnlyFiles: (await listDriveAccountFiles(account)).filter((entry) => !localPaths.has(entry.path)).length,
      pendingUploads: pending.length,
      lastSyncedAt: pending.length > 0 ? (this.accountStatuses.get(key)?.lastSyncedAt ?? null) : Date.now(),
    };
    this.accountStatuses.set(key, status);
    if (pending.length === 0) return 0;
    // With encryption on and no key yet, or one whose recovery code isn't saved yet, nothing goes up: never a plain
    // copy instead.
    if (settings.encrypt && !sealKey) {
      status.state = "idle";
      return 0;
    }
    // Uploads never compete with a download.
    const uploads = new AbortController();
    let held = false;
    const holdForDownloads = () => {
      if (held) return true;
      if (!isGalleryDlRunActive()) return false;
      held = true;
      uploads.abort();
      status.state = "paused";
      this.waitForDownloads();
      return true;
    };
    if (holdForDownloads()) return null;
    if (settings.paused) {
      status.state = "paused";
      return 0;
    }

    const remote = pass.remote.get(key);
    const existing = sealKey ? remote?.sealed.find((folder) => folder.key.id === sealKey.id)?.id : remote?.plainId;
    const accountFolderId =
      existing ??
      (sealKey
        ? await createDriveFolder(sealedFolderName(), pass.rootFolderId, sealedFolderProperties(sealKey, account), signal)
        : await findOrCreateDriveFolder(account, pass.rootFolderId, signal));
    const sending = { ...pass, signal: AbortSignal.any([signal, uploads.signal]) };
    // Subfolder ids inside this account ("Image", "Image/2026", "Video"), by relative path. The promise is kept, not
    // the id: two uploads that need the same new folder must not each create it.
    const folders = new Map([["", Promise.resolve(accountFolderId)]]);
    const folderId = (relFolder: string): Promise<string> => {
      // An encrypted folder is flat: each file's path is in its sealed record, out of Drive's sight.
      const known = folders.get(sealKey ? "" : relFolder);
      if (known) return known;
      const cut = relFolder.lastIndexOf("/");
      const found = folderId(relFolder.slice(0, Math.max(0, cut))).then((parent) =>
        findOrCreateDriveFolder(relFolder.slice(cut + 1), parent, sending.signal),
      );
      folders.set(relFolder, found);
      // So that the next file asks again.
      found.catch(() => {
        if (folders.get(relFolder) === found) folders.delete(relFolder);
      });
      return found;
    };
    // The local media index already knows dimensions and durations; fill any missing video durations from headers before upload.
    const metas = new Map<string, ReturnType<typeof completeVideoDurations>>();

    // Files that failed last time go last, so a bad one can't hold up the rest.
    const failedBefore = (file: LocalMediaFile) => Number(this.failedUploads.has(uploadId(account, file)));
    pending.sort((a, b) => failedBefore(a) - failedBefore(b));

    const queue = [...pending];
    const smallRoom = room(SMALL_UPLOADS_BYTES);
    let uploaded = 0;
    let failed = 0;
    let largeNow = 0;
    let fatal: { error: unknown } | null = null;

    /** The next file in line, passing over large ones while enough of them are on their way. */
    const nextFile = (): LocalMediaFile | undefined => {
      const at = largeNow < LARGE_UPLOADS_AT_ONCE ? 0 : queue.findIndex((file) => !isLarge(file));
      return at < 0 ? undefined : queue.splice(at, 1)[0];
    };

    // Of the files on their way the one that started first is named, so the line doesn't jump with every small file.
    const underway = new Set<{ file: LocalMediaFile; percent: number | null }>();
    const showWorking = () => {
      const [first] = underway;
      if (first) {
        const { path, name } = first.file;
        this.working = { account, path, name, done: uploaded, total: pending.length, percent: first.percent, others: underway.size - 1 };
      }
    };

    const uploadOne = async (file: LocalMediaFile): Promise<void> => {
      const shown = { file, percent: isLarge(file) ? 0 : null };
      underway.add(shown);
      showWorking();
      try {
        const { dir } = file.folder;
        let meta = metas.get(dir);
        if (!meta) metas.set(dir, (meta = completeVideoDurations(dir, file.folder.files)));
        const { dimensions, durations } = await meta;
        const upload: Upload = {
          account,
          file,
          parentId: await folderId(file.folder.relFolder),
          dimensions: dimensions[file.name],
          duration: durations[file.name],
          onProgress: (sent, total) => {
            if (shown.percent !== null) shown.percent = total > 0 ? sent / total : 1;
            showWorking();
            // A large file can take many minutes, and continues later from where it got to.
            if (isLarge(file)) holdForDownloads();
          },
        };
        const send = () => {
          sending.signal.throwIfAborted();
          return this.uploadFile(sending, upload);
        };
        await (isLarge(file) ? send() : smallRoom(file.size, send));
        this.failedUploads.delete(uploadId(account, file));
        pass.failuresInARow = 0;
        uploaded += 1;
        status.uploadedFiles += 1;
        status.pendingUploads = pending.length - uploaded;
      } catch (caught) {
        if (sending.signal.aborted) return;
        // Deleted or moved since the scan, so there is nothing left to upload.
        if ((caught as NodeJS.ErrnoException).code === "ENOENT") return;
        if (stopsThePass(caught)) {
          fatal = { error: caught };
          uploads.abort();
          return;
        }
        console.warn(`grabberX: ${account}/${file.path} couldn't be uploaded to Google Drive.`, caught);
        this.failedUploads.add(uploadId(account, file));
        failed += 1;
        pass.failuresInARow += 1;
        if (pass.failuresInARow >= MAX_FAILURES_IN_A_ROW) {
          fatal = { error: caught };
          uploads.abort();
        }
      } finally {
        underway.delete(shown);
        showWorking();
      }
    };

    const worker = async (): Promise<void> => {
      while (!sending.signal.aborted && !holdForDownloads()) {
        const file = nextFile();
        // Whoever is sending a large file takes the ones that are left.
        if (!file) return;
        const large = isLarge(file);
        if (large) largeNow += 1;
        await uploadOne(file);
        if (large) largeNow -= 1;
      }
    };
    this.sentAtOnce = Math.min(settings.uploadConcurrency, this.pace, pending.length);
    await Promise.all(Array.from({ length: this.sentAtOnce }, worker));
    if (signal.aborted || held) return null;
    const stopped = fatal as { error: unknown } | null;
    if (stopped) throw stopped.error;

    status.state = failed > 0 ? "error" : "synced";
    status.pendingUploads = failed;
    if (failed === 0) status.lastSyncedAt = Date.now();
    else status.error = `${countFiles(failed)} couldn't be uploaded`;
    return failed;
  }

  private async uploadFile({ signal, sealKey }: Pass, { account, file, parentId, onProgress, ...meta }: Upload): Promise<void> {
    let { dimensions, duration } = meta;
    let thumbnail: Buffer | null = null;
    if (sealKey) {
      const preview = await previewOf(file);
      signal.throwIfAborted();
      thumbnail = preview.thumbnail;
      dimensions ??= preview.dimensions;
      duration ??= preview.seconds;
    }
    const mtimeMs = Math.floor(file.mtimeMs);
    const size = dimensions ? { width: dimensions[0], height: dimensions[1] } : {};
    const sessionKey = `${account.toLowerCase()}/${file.path}`;
    const { ctimeMs } = await stat(file.full);
    const target = { size: file.size, mtimeMs, ctimeMs, parentId, keyId: sealKey?.id };
    const saved = await findUploadSession(sessionKey, target);
    let seed: SealedSeed | undefined;
    const remote = await uploadDriveFile({
      parentId,
      name: file.name,
      mimeType: mimeTypeOf(file.name) ?? "application/octet-stream",
      filePath: file.full,
      size: file.size,
      mtimeMs: file.mtimeMs,
      appProperties: sealKey
        ? {}
        : {
            gatherAccount: account,
            gatherPath: file.path,
            gatherSize: String(file.size),
            gatherMtime: String(mtimeMs),
            ...(dimensions ? { gatherWidth: String(dimensions[0]), gatherHeight: String(dimensions[1]) } : {}),
            ...(duration !== undefined ? { gatherDuration: String(duration) } : {}),
          },
      seal: sealKey
        ? (resuming) => {
            seed = (resuming ? saved?.seed : undefined) ?? newSealedSeed(sealKey, file.size, thumbnail);
            return sealedFileUpload(sealKey, seed, { path: file.path, size: file.size, mtimeMs, ...size, duration });
          }
        : undefined,
      sessionUri: saved?.uri,
      onSession: (uri) => (uri ? saveUploadSession(sessionKey, uri, target, seed) : forgetUploadSession(sessionKey)),
      onProgress,
      signal,
    });

    await recordDriveUploadedFile({
      fileId: remote.id,
      account,
      path: file.path,
      name: file.name,
      size: file.size,
      mtimeMs: file.mtimeMs,
      kind: file.kind,
      ...size,
      ...(duration !== undefined ? { duration } : {}),
      ...(remote.thumbnailLink && !sealKey ? { thumbnailLink: remote.thumbnailLink } : {}),
      ...(sealKey && seed
        ? { sealed: { keyId: sealKey.id, salt: seed.salt.toString("base64url"), blockBytes: BLOCK_BYTES, thumbBytes: seed.thumbnail.length } }
        : {}),
      syncedAt: Date.now(),
    });
    await forgetUploadSession(sessionKey);
  }

  async status(): Promise<DriveStatus> {
    const [settings, auth, cache, keys] = await Promise.all([
      getDriveSettings(),
      getDriveAuthPublic(),
      driveCacheUse(),
      getDriveKeyStatus(),
    ]);

    let state = this.state;
    if (!settings.enabled) state = "disabled";
    else if (auth.expired) state = "expired";
    else if (!auth.connected) state = "signed_out";
    else if (state === "disabled" || state === "signed_out") state = "idle";

    // The selected accounts, then any others found on Drive, one per folder name.
    const remote = settings.enabled ? await listDriveAccounts() : [];
    const names = new Map<string, string>();
    for (const name of [...settings.accounts, ...remote.map((item) => item.account)]) {
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
    const accounts = await Promise.all(
      [...names].map(async ([key, account]): Promise<DriveAccountStatus> => {
        const live = this.accountStatuses.get(key);
        if (live) return { ...live };
        const files = settings.enabled ? await listDriveAccountFiles(account) : [];
        return {
          account,
          state: files.length > 0 ? "synced" : "idle",
          localFiles: 0,
          uploadedFiles: files.length,
          remoteOnlyFiles: 0,
          pendingUploads: 0,
          lastSyncedAt: remote.find((item) => item.account.toLowerCase() === key)?.lastSyncedAt ?? null,
        };
      }),
    );

    return {
      enabled: settings.enabled,
      paused: settings.paused,
      state,
      auth,
      encryption: { ...keys, on: settings.encrypt, lockedFolders: settings.enabled ? this.lockedFolders : 0 },
      working: this.working ? { ...this.working } : null,
      accounts,
      // Only what the limit is about: accounts kept on this PC are apart.
      cacheBytes: cache.opened,
      keep: driveKeepProgress(),
      cacheLimitMB: settings.cacheLimitMB,
      lastSyncedAt: this.lastSyncedAt,
      retryAt: this.retryAt,
      error: this.error,
    };
  }
}

// Not `perHome`: stopping has to reach the engine that is running, whatever the state folder says by then.
const held = () => globalSingleton("drive.engine", () => ({ home: "", engine: null as DriveSyncEngine | null }));

export function getDriveEngine(): DriveSyncEngine {
  const slot = held();
  const home = gatherHome();
  if (!slot.engine || slot.home !== home) Object.assign(slot, { home, engine: new DriveSyncEngine() });
  return slot.engine!;
}

export async function startDriveEngineIfEnabled(): Promise<void> {
  if ((await getDriveSettings()).enabled) await getDriveEngine().start();
}

export async function stopDriveEngine(): Promise<void> {
  await held().engine?.stop();
  cancelDriveSignIn();
}
