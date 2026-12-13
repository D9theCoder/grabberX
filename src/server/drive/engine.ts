import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDriveSyncableFile } from "@/lib/drive";
import type { DriveAccountStatus, DriveFileEntry, DriveStatus, DriveSyncState, DriveWorking } from "@/lib/drive";
import { mediaKindOf } from "@/lib/media-types";
import { cancelDriveSignIn, DriveAuthError, getDriveAuthPublic } from "@/server/drive/auth";
import { getDriveCacheBytes } from "@/server/drive/cache";
import {
  clearPendingDriveRename,
  getPendingDriveRenames,
  listDriveAccountFiles,
  listDriveAccounts,
  recordDriveUploadedFile,
  replaceDriveAccountFiles,
} from "@/server/drive/catalog";
import {
  createDriveFolder,
  DriveApiError,
  findOrCreateDriveFolder,
  isDriveFolderMime,
  listDriveFolderChildren,
  renameDriveFolder,
  setDriveProperties,
  uploadDriveFile,
  verifyDriveFolder,
} from "@/server/drive/client";
import type { DriveRemoteItem } from "@/server/drive/client";
import { BLOCK_BYTES } from "@/server/drive/crypto";
import type { DriveKey } from "@/server/drive/crypto";
import { getDriveKeyStatus, loadDriveKeyring } from "@/server/drive/keys";
import type { DriveKeyring } from "@/server/drive/keys";
import {
  isSealedItem,
  newSealedSeed,
  openSealedFile,
  openSealedFolder,
  SEALED_THUMB_SIZE,
  sealedFileUpload,
  sealedFolderName,
  sealedFolderProperties,
} from "@/server/drive/sealed";
import type { SealedSeed } from "@/server/drive/sealed";
import { getDriveSettings, saveDriveRootFolderId } from "@/server/drive/settings";
import { findUploadSession, forgetUploadSession, saveUploadSession } from "@/server/drive/upload-sessions";
import { mimeTypeOf, parseRelativePath } from "@/server/media";
import { knownMeta } from "@/server/media-index";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { runQueue } from "@/server/run-queue";
import { gatherHome, getSettings } from "@/server/store";
import { cachedThumbnail, getThumbnail, readDimensions } from "@/server/thumbs";
import { captureVideoPoster, findFfmpeg } from "@/server/video-poster";
import { folderChanges } from "@/server/warm-signal";

const PERIODIC_SYNC_MS = 5 * 60 * 1000;
const BASE_BACKOFF_MS = 15_000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const PAUSE_RECHECK_MS = 4_000;
const STORAGE_FULL_RECHECK_MS = 60 * 60 * 1000;
/** A run of failures this long means Drive itself is in trouble, not one file. */
const MAX_FAILURES_IN_A_ROW = 5;

/** Errors that would fail every file the same way, so the pass stops instead of trying the rest. */
function stopsThePass(error: unknown): boolean {
  if (error instanceof DriveAuthError) return true;
  if (!(error instanceof DriveApiError)) return false;
  return error.kind === "auth" || error.kind === "rate_limit" || error.kind === "offline" || error.kind === "storage_full";
}

function countFiles(count: number): string {
  return count === 1 ? "1 file" : `${count.toLocaleString()} files`;
}

interface LocalMediaFile {
  path: string;
  name: string;
  full: string;
  size: number;
  mtimeMs: number;
  kind: "image" | "video";
}

function isSafeRel(name: string): boolean {
  try {
    parseRelativePath(name);
    return true;
  } catch {
    return false;
  }
}

/** Walks one local account folder for media files ONLY. Explicitly skips `archive.sqlite3`, `.part`, and dot-folders. */
async function scanLocalAccountMedia(accountDir: string): Promise<LocalMediaFile[]> {
  const results: LocalMediaFile[] = [];
  const walk = async (dir: string, prefix: string) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!isSafeRel(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, `${prefix}${entry.name}/`);
        continue;
      }
      if (!entry.isFile() || !isDriveSyncableFile(entry.name)) continue;
      const kind = mediaKindOf(entry.name);
      if (!kind) continue;
      const info = await stat(full).catch(() => null);
      if (!info?.isFile()) continue;
      results.push({
        path: `${prefix}${entry.name}`,
        name: entry.name,
        full,
        size: info.size,
        mtimeMs: info.mtimeMs,
        kind,
      });
    }
  };
  await walk(accountDir, "");
  // Newest first so recent media lands on Drive first.
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

/** The catalog entry of an encrypted copy, or null when it can't be opened or isn't a media file. */
function sealedEntry(account: string, child: DriveRemoteItem, keyring: DriveKeyring): DriveFileEntry | null {
  const opened = openSealedFile(child, keyring);
  if (opened === "locked" || opened === null) return null;
  let path: string;
  try {
    path = parseRelativePath(opened.path).join("/");
  } catch {
    return null;
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
  const kind = isDriveSyncableFile(name) ? mediaKindOf(name) : null;
  if (!kind) return null;
  const { size, mtimeMs, width, height, duration, sealed } = opened;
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
    sealed,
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
  const children = await listDriveFolderChildren(folderId, signal);
  const found: DriveFileEntry[] = [];
  for (const child of children) {
    if (isDriveFolderMime(child.mimeType)) {
      if (!isSafeRel(child.name)) continue;
      const nested = await listDriveTree(account, child.id, `${prefix}${child.name}/`, keyring, signal);
      found.push(...nested);
      continue;
    }
    if (isSealedItem(child)) {
      const entry = sealedEntry(account, child, keyring);
      if (entry) found.push(entry);
      continue;
    }
    if (!isDriveSyncableFile(child.name)) continue;
    const kind = mediaKindOf(child.name);
    if (!kind) continue;
    const rawPath = child.appProperties?.gatherPath || `${prefix}${child.name}`;
    let safePath: string;
    try {
      safePath = parseRelativePath(rawPath).join("/");
    } catch {
      continue;
    }
    const size = Number(child.size ?? child.appProperties?.gatherSize ?? 0) || 0;
    const mtimeFromProp = Number(child.appProperties?.gatherMtime);
    const mtimeMs = Number.isFinite(mtimeFromProp) && mtimeFromProp > 0 ? mtimeFromProp : Date.parse(child.modifiedTime ?? "") || Date.now();
    const width =
      child.imageMediaMetadata?.width ??
      child.videoMediaMetadata?.width ??
      (child.appProperties?.gatherWidth ? Number(child.appProperties.gatherWidth) : undefined);
    const height =
      child.imageMediaMetadata?.height ??
      child.videoMediaMetadata?.height ??
      (child.appProperties?.gatherHeight ? Number(child.appProperties.gatherHeight) : undefined);
    const durationMs = child.videoMediaMetadata?.durationMillis ? Number(child.videoMediaMetadata.durationMillis) : NaN;
    const durationProp = child.appProperties?.gatherDuration ? Number(child.appProperties.gatherDuration) : NaN;
    const duration = Number.isFinite(durationMs) ? durationMs / 1000 : Number.isFinite(durationProp) ? durationProp : undefined;

    found.push({
      fileId: child.id,
      account,
      path: safePath,
      name: child.name,
      size,
      mtimeMs,
      kind,
      ...(width && height ? { width, height } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(child.thumbnailLink ? { thumbnailLink: child.thumbnailLink } : {}),
      syncedAt: Date.now(),
    });
  }
  return found;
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
function remoteAccountsOf(
  children: readonly DriveRemoteItem[],
  keyring: DriveKeyring,
): { accounts: Map<string, RemoteAccount>; locked: number } {
  const accounts = new Map<string, RemoteAccount>();
  let locked = 0;
  const accountOf = (name: string): RemoteAccount => {
    const key = name.toLowerCase();
    let account = accounts.get(key);
    if (!account) accounts.set(key, (account = { name, plainId: null, sealed: [] }));
    return account;
  };
  const usable = (name: string) => isValidFolderName(name) && !isReserved(name);

  for (const child of children) {
    if (!isDriveFolderMime(child.mimeType)) continue;
    if (isSealedItem(child)) {
      const opened = openSealedFolder(child, keyring);
      if (opened === "locked") locked += 1;
      else if (opened && usable(opened.account)) {
        accountOf(opened.account).sealed.push({ id: child.id, key: opened.key, properties: child.appProperties ?? {} });
      }
      continue;
    }
    if (usable(child.name)) accountOf(child.name).plainId = child.id;
  }
  return { accounts, locked };
}

/** What Drive can't work out from an encrypted copy: the preview and, for a picture, its size. */
async function previewOf(
  file: LocalMediaFile,
): Promise<{ thumbnail: Buffer | null; dimensions?: [number, number]; seconds?: number }> {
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
    const poster = ffmpeg ? await captureVideoPoster(ffmpeg, file.full, info) : null;
    return { thumbnail: await cachedThumbnail(file.full, SEALED_THUMB_SIZE, info), seconds: poster?.seconds ?? undefined };
  } catch (error) {
    // A file without a preview is still worth backing up.
    console.warn(`grabberX: no Drive preview for ${file.name}.`, error);
    return { thumbnail: null };
  }
}

function hasActiveDownload(): boolean {
  return runQueue.list().some((run) => run.status === "running");
}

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
  private readonly onFolderChanged = () => {
    void this.nudge();
  };

  async start(): Promise<void> {
    if (this.started) return;
    const settings = await getDriveSettings();
    if (!settings.enabled) {
      this.state = "disabled";
      return;
    }
    this.started = true;
    folderChanges.on("changed", this.onFolderChanged);
    this.schedule(500);
  }

  async stop(): Promise<void> {
    this.started = false;
    folderChanges.off("changed", this.onFolderChanged);
    this.clearTimer();
    this.abort?.abort();
    cancelDriveSignIn();
    if (this.running) await this.running.catch(() => {});
    this.working = null;
    this.state = "disabled";
  }

  /** Called when settings change (enable/disable/accounts) or sign-in completes. */
  async reload(): Promise<void> {
    const settings = await getDriveSettings();
    if (!settings.enabled) {
      await this.stop();
      return;
    }
    if (!this.started) {
      this.started = true;
      folderChanges.on("changed", this.onFolderChanged);
    }
    this.backoffMs = BASE_BACKOFF_MS;
    this.error = null;
    this.retryAt = null;
    this.lockedFolders = 0;
    // Abort any running pass so newly deselected accounts stop promptly, then start fresh.
    this.abort?.abort();
    if (this.running) await this.running.catch(() => {});
    this.schedule(50);
  }

  /** Keeps in-memory status aligned when a local account folder is renamed. */
  renameAccountStatus(from: string, to: string): void {
    const fromKey = from.toLowerCase();
    const toKey = to.toLowerCase();
    const existing = this.accountStatuses.get(fromKey);
    if (!existing) return;
    if (fromKey !== toKey) this.accountStatuses.delete(fromKey);
    this.accountStatuses.set(toKey, { ...existing, account: to });
  }

  /** Runs a single sync pass right now and awaits its completion (used by "Sync now" and tests). */
  async syncNow(): Promise<DriveStatus> {
    const settings = await getDriveSettings();
    if (!settings.enabled) {
      this.state = "disabled";
      return this.status();
    }
    this.clearTimer();
    this.backoffMs = BASE_BACKOFF_MS;
    this.error = null;
    this.retryAt = null;
    await this.runOnce();
    return this.status();
  }

  private async nudge(): Promise<void> {
    const settings = await getDriveSettings();
    if (!settings.enabled) return;
    if (!this.running) this.schedule(1500);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(delayMs: number): void {
    this.clearTimer();
    if (!this.started) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runOnce();
    }, delayMs);
    this.timer.unref();
  }

  private async runOnce(): Promise<void> {
    if (this.running) return this.running;
    const task = this.executePass().finally(() => {
      this.running = null;
      this.abort = null;
      this.working = null;
    });
    this.running = task;
    return task;
  }

  private async executePass(): Promise<void> {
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

    const controller = new AbortController();
    this.abort = controller;
    const signal = controller.signal;
    this.state = "syncing";
    this.error = null;
    this.retryAt = null;

    try {
      // 1. Ensure top-level `grabberX` folder exists on Drive.
      let rootFolderId = settings.rootFolderId;
      if (rootFolderId) {
        const stillValid = await verifyDriveFolder(rootFolderId, signal);
        if (!stillValid) rootFolderId = null;
      }
      if (!rootFolderId) {
        rootFolderId = await findOrCreateDriveFolder(settings.rootFolderName, undefined, signal);
        await saveDriveRootFolderId(rootFolderId);
      }

      // 2. Discover existing account folders under `grabberX/` on Drive.
      const keyring = await loadDriveKeyring();
      const rootChildren = await listDriveFolderChildren(rootFolderId, signal);
      const { accounts: remoteAccounts, locked } = remoteAccountsOf(rootChildren, keyring);
      this.lockedFolders = locked;

      // Apply any local account renames to the remote Drive folder before scanning so the old name
      // never reappears as a duplicate Drive-only account and existing files are not re-uploaded.
      const pendingRenames = await getPendingDriveRenames();
      for (const { from, to } of pendingRenames) {
        if (signal.aborted) return;
        const fromKey = from.toLowerCase();
        const toKey = to.toLowerCase();
        const source = remoteAccounts.get(fromKey);
        const target = remoteAccounts.get(toKey);
        if (source && (!target || target === source)) {
          if (source.plainId) await renameDriveFolder(source.plainId, to, signal);
          for (const folder of source.sealed) {
            const properties = sealedFolderProperties(folder.key, to);
            // Drive merges properties, so whatever the new record doesn't use has to be cleared.
            const cleared = Object.fromEntries(Object.keys(folder.properties).map((name) => [name, null]));
            await setDriveProperties(folder.id, { ...cleared, ...properties }, signal);
            folder.properties = properties;
          }
          remoteAccounts.delete(fromKey);
          remoteAccounts.set(toKey, { ...source, name: to });
        }
        await clearPendingDriveRename(from);
      }

      // Build the union of selected accounts + remote-only accounts discovered on Drive.
      const selectedKeys = new Set(settings.accounts.map((a) => a.toLowerCase()));
      const appSettings = await getSettings();

      // Sync remote catalog for every remote account folder on Drive so Drive-only accounts & files appear seamlessly.
      for (const [key, remote] of remoteAccounts) {
        if (signal.aborted) return;
        const remoteFiles: DriveFileEntry[] = [];
        for (const folderId of [remote.plainId, ...remote.sealed.map((folder) => folder.id)]) {
          if (folderId) remoteFiles.push(...(await listDriveTree(remote.name, folderId, "", keyring, signal)));
        }
        // The catalog keeps one copy of a path: the newest file, and of two alike the encrypted one.
        remoteFiles.sort((a, b) => a.mtimeMs - b.mtimeMs || Number(Boolean(a.sealed)) - Number(Boolean(b.sealed)));
        await replaceDriveAccountFiles(remote.name, remoteFiles);
        if (!selectedKeys.has(key)) {
          const count = new Set(remoteFiles.map((entry) => entry.path)).size;
          this.accountStatuses.set(key, {
            account: remote.name,
            state: "synced",
            localFiles: 0,
            uploadedFiles: count,
            remoteOnlyFiles: count,
            pendingUploads: 0,
            lastSyncedAt: Date.now(),
          });
        }
      }

      // 3. For each selected account, compare local media against remote catalog and upload missing files.
      const sealKey = settings.encrypt ? keyring.active : null;
      // An encrypted copy whose key is gone can't be read any more, so it doesn't count as backed up.
      const readable = (entry: DriveFileEntry) => !entry.sealed || keyring.find(entry.sealed.keyId) !== null;
      let failedFiles = 0;
      let failuresInARow = 0;
      for (const account of settings.accounts) {
        if (signal.aborted) return;
        const key = account.toLowerCase();
        const accountDir = resolveAccountDir(appSettings.mediaRoot, account);
        const dirInfo = await stat(accountDir).catch(() => null);
        const localFiles = dirInfo?.isDirectory() ? await scanLocalAccountMedia(accountDir) : [];

        // Refresh remote list if folder exists on Drive (already fetched above if present).
        // Include hidden (locally deleted) entries when deciding what still needs upload so a restored
        // file isn't re-uploaded as a duplicate, but exclude them from remoteOnlyCount.
        const remoteAccount = remoteAccounts.get(key);
        const allRemoteFiles = await listDriveAccountFiles(account, { includeHidden: true });
        const visibleRemoteFiles = await listDriveAccountFiles(account);
        const remoteByPath = new Map(allRemoteFiles.filter(readable).map((entry) => [entry.path, entry]));
        const localByPath = new Map(localFiles.map((file) => [file.path, file]));

        const toUpload = localFiles.filter((file) => {
          const existing = remoteByPath.get(file.path);
          return !existing || existing.size !== file.size;
        });
        const remoteOnlyCount = visibleRemoteFiles.filter((entry) => !localByPath.has(entry.path)).length;

        const acctStatus: DriveAccountStatus = {
          account,
          state: toUpload.length > 0 ? "syncing" : "synced",
          localFiles: localFiles.length,
          uploadedFiles: allRemoteFiles.length,
          remoteOnlyFiles: remoteOnlyCount,
          pendingUploads: toUpload.length,
          lastSyncedAt: this.accountStatuses.get(key)?.lastSyncedAt ?? null,
        };
        this.accountStatuses.set(key, acctStatus);

        if (toUpload.length === 0) {
          acctStatus.state = "synced";
          acctStatus.lastSyncedAt = Date.now();
          continue;
        }

        // With encryption on and no key yet, nothing goes up: never a plain copy instead.
        if (settings.encrypt && !sealKey) {
          acctStatus.state = "idle";
          continue;
        }

        // Pause uploads while a gallery-dl download is active so we never slow down downloads.
        if (hasActiveDownload()) {
          acctStatus.state = "paused";
          this.state = "paused";
          this.schedule(PAUSE_RECHECK_MS);
          return;
        }

        let remoteFolderId = sealKey
          ? (remoteAccount?.sealed.find((folder) => folder.key.id === sealKey.id)?.id ?? null)
          : (remoteAccount?.plainId ?? null);
        if (!remoteFolderId) {
          remoteFolderId = sealKey
            ? await createDriveFolder(sealedFolderName(), rootFolderId, sealedFolderProperties(sealKey, account), signal)
            : await findOrCreateDriveFolder(account, rootFolderId, signal);
        }

        // Cache created subfolder IDs inside this account (e.g. "Image", "Image/2026", "Video").
        const subfolderCache = new Map<string, string>();
        const ensureSubfolder = async (relDir: string): Promise<string> => {
          // An encrypted folder is flat: each file's path is in its sealed record, out of Drive's sight.
          if (!relDir || sealKey) return remoteFolderId!;
          const cached = subfolderCache.get(relDir);
          if (cached) return cached;
          const segments = relDir.split("/");
          let parent = remoteFolderId!;
          let built = "";
          for (const seg of segments) {
            built = built ? `${built}/${seg}` : seg;
            const known = subfolderCache.get(built);
            if (known) {
              parent = known;
            } else {
              parent = await findOrCreateDriveFolder(seg, parent, signal);
              subfolderCache.set(built, parent);
            }
          }
          return parent;
        };

        // Pre-read local media index dimensions/durations so uploaded files carry metadata on Drive.
        const metaCache = new Map<string, Awaited<ReturnType<typeof knownMeta>>>();
        const getFolderMeta = async (relDir: string) => {
          let meta = metaCache.get(relDir);
          if (!meta) {
            const folderFull = relDir ? join(accountDir, ...relDir.split("/")) : accountDir;
            const inFolder = localFiles
              .filter((f) => {
                const parent = f.path.slice(0, Math.max(0, f.path.lastIndexOf("/")));
                return parent === relDir;
              })
              .map((f) => ({ name: f.name, size: f.size, mtimeMs: f.mtimeMs, kind: f.kind }));
            meta = await knownMeta(folderFull, inFolder);
            metaCache.set(relDir, meta);
          }
          return meta;
        };

        const uploadId = (file: LocalMediaFile) => `${key}/${file.path}|${file.size}|${Math.floor(file.mtimeMs)}`;
        // Files that failed last time go last, so a bad one can't hold up the rest.
        toUpload.sort((a, b) => Number(this.failedUploads.has(uploadId(a))) - Number(this.failedUploads.has(uploadId(b))));

        let uploadedThisPass = 0;
        let failedHere = 0;
        for (const file of toUpload) {
          if (signal.aborted) return;
          if (hasActiveDownload()) {
            acctStatus.state = "paused";
            this.state = "paused";
            this.schedule(PAUSE_RECHECK_MS);
            return;
          }
          try {
            const relDir = file.path.slice(0, Math.max(0, file.path.lastIndexOf("/")));
            const parentId = await ensureSubfolder(relDir);
            const meta = await getFolderMeta(relDir);
            // Typed as maybe missing: the build's tsconfig turns off noUncheckedIndexedAccess.
            let dims: [number, number] | undefined = meta.dimensions[file.name];
            let duration: number | undefined = meta.durations[file.name];

            this.working = {
              account,
              path: file.path,
              name: file.name,
              done: uploadedThisPass,
              total: toUpload.length,
              percent: 0,
            };

            let thumbnail: Buffer | null = null;
            if (sealKey) {
              const preview = await previewOf(file);
              if (signal.aborted) return;
              thumbnail = preview.thumbnail;
              dims ??= preview.dimensions;
              duration ??= preview.seconds;
            }

            const appProperties: Record<string, string> = sealKey
              ? {}
              : {
                  gatherAccount: account,
                  gatherPath: file.path,
                  gatherSize: String(file.size),
                  gatherMtime: String(Math.floor(file.mtimeMs)),
                  ...(dims ? { gatherWidth: String(dims[0]), gatherHeight: String(dims[1]) } : {}),
                  ...(duration !== undefined ? { gatherDuration: String(duration) } : {}),
                };
            const details = {
              path: file.path,
              size: file.size,
              mtimeMs: Math.floor(file.mtimeMs),
              width: dims?.[0],
              height: dims?.[1],
              duration,
            };

            const sessionKey = `${key}/${file.path}`;
            const target = { size: file.size, mtimeMs: Math.floor(file.mtimeMs), parentId, keyId: sealKey?.id };
            const saved = await findUploadSession(sessionKey, target);
            let seed: SealedSeed | undefined;
            const remote = await uploadDriveFile({
              parentId,
              name: file.name,
              mimeType: mimeTypeOf(file.name) ?? "application/octet-stream",
              filePath: file.full,
              size: file.size,
              mtimeMs: file.mtimeMs,
              appProperties,
              seal: sealKey
                ? (resuming) => {
                    seed = (resuming ? saved?.seed : undefined) ?? newSealedSeed(sealKey, file.size, thumbnail);
                    return sealedFileUpload(sealKey, seed, details);
                  }
                : undefined,
              sessionUri: saved?.uri,
              onSession: (uri) => (uri ? saveUploadSession(sessionKey, uri, target, seed) : forgetUploadSession(sessionKey)),
              onProgress: (sent, total) => {
                if (this.working) {
                  this.working = { ...this.working, percent: total > 0 ? sent / total : 1 };
                }
              },
              signal,
            });

            const entry: DriveFileEntry = {
              fileId: remote.id,
              account,
              path: file.path,
              name: file.name,
              size: file.size,
              mtimeMs: file.mtimeMs,
              kind: file.kind,
              ...(dims ? { width: dims[0], height: dims[1] } : {}),
              ...(duration !== undefined ? { duration } : {}),
              ...(remote.thumbnailLink && !sealKey ? { thumbnailLink: remote.thumbnailLink } : {}),
              ...(sealKey && seed
                ? {
                    sealed: {
                      keyId: sealKey.id,
                      salt: seed.salt.toString("base64url"),
                      blockBytes: BLOCK_BYTES,
                      thumbBytes: seed.thumbnail.length,
                    },
                  }
                : {}),
              syncedAt: Date.now(),
            };
            await recordDriveUploadedFile(entry);
            await forgetUploadSession(sessionKey);
            this.failedUploads.delete(uploadId(file));
            failuresInARow = 0;
            uploadedThisPass += 1;
            acctStatus.uploadedFiles += 1;
            acctStatus.pendingUploads = Math.max(0, toUpload.length - uploadedThisPass);
          } catch (caught) {
            if (signal.aborted) return;
            if (stopsThePass(caught)) throw caught;
            // Deleted or moved since the scan, so there is nothing left to upload.
            if ((caught as NodeJS.ErrnoException).code === "ENOENT") continue;
            console.warn(`grabberX: ${account}/${file.path} couldn't be uploaded to Google Drive.`, caught);
            this.failedUploads.add(uploadId(file));
            failedHere += 1;
            failuresInARow += 1;
            if (failuresInARow >= MAX_FAILURES_IN_A_ROW) throw caught;
          }
        }

        acctStatus.state = failedHere > 0 ? "error" : "synced";
        acctStatus.pendingUploads = failedHere;
        if (failedHere === 0) acctStatus.lastSyncedAt = Date.now();
        acctStatus.error = failedHere > 0 ? `${countFiles(failedHere)} couldn't be uploaded` : undefined;
        failedFiles += failedHere;
      }

      this.backoffMs = BASE_BACKOFF_MS;
      this.lastSyncedAt = Date.now();
      this.state = failedFiles > 0 ? "error" : "idle";
      this.error = failedFiles > 0 ? `${countFiles(failedFiles)} couldn't be uploaded. grabberX tries again later.` : null;
      this.schedule(PERIODIC_SYNC_MS);
    } catch (caught) {
      if (signal.aborted) return;
      if (caught instanceof DriveApiError) {
        if (caught.kind === "auth") {
          this.state = "expired";
          this.error = caught.message;
          for (const acct of this.accountStatuses.values()) {
            if (acct.state === "syncing") acct.state = "expired";
          }
          return;
        }
        if (caught.kind === "rate_limit") {
          const delay = Math.min(MAX_BACKOFF_MS, caught.retryAfterMs ?? this.backoffMs);
          this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
          this.state = "rate_limited";
          this.retryAt = Date.now() + delay;
          this.error = caught.message;
          for (const acct of this.accountStatuses.values()) {
            if (acct.state === "syncing") acct.state = "rate_limited";
          }
          this.schedule(delay);
          return;
        }
        if (caught.kind === "storage_full") {
          this.state = "error";
          this.error = "Google Drive is full. Free up space, then press Sync now.";
          this.retryAt = Date.now() + STORAGE_FULL_RECHECK_MS;
          for (const acct of this.accountStatuses.values()) {
            if (acct.state !== "syncing") continue;
            acct.state = "error";
            acct.error = "Drive is full";
          }
          this.schedule(STORAGE_FULL_RECHECK_MS);
          return;
        }
        if (caught.kind === "offline") {
          const delay = this.backoffMs;
          this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
          this.state = "offline";
          this.retryAt = Date.now() + delay;
          this.error = null;
          for (const acct of this.accountStatuses.values()) {
            if (acct.state === "syncing") acct.state = "offline";
          }
          this.schedule(delay);
          return;
        }
        this.state = "error";
        this.error = caught.message;
        const delay = this.backoffMs;
        this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
        this.retryAt = Date.now() + delay;
        for (const acct of this.accountStatuses.values()) {
          if (acct.state === "syncing") acct.state = "error";
        }
        this.schedule(delay);
        return;
      }
      if (caught instanceof DriveAuthError) {
        this.state = caught.kind === "offline" ? "offline" : caught.kind === "expired" ? "expired" : "signed_out";
        this.error = caught.kind === "offline" ? null : caught.message;
        if (caught.kind === "offline") this.schedule(this.backoffMs);
        return;
      }
      this.state = "error";
      this.error = caught instanceof Error ? caught.message : "Google Drive sync failed.";
      this.schedule(this.backoffMs);
    }
  }

  async status(): Promise<DriveStatus> {
    const [settings, auth, cacheBytes, keys] = await Promise.all([
      getDriveSettings(),
      getDriveAuthPublic(),
      getDriveCacheBytes(),
      getDriveKeyStatus(),
    ]);

    let state: DriveSyncState = this.state;
    if (!settings.enabled) state = "disabled";
    else if (auth.expired) state = "expired";
    else if (!auth.connected) state = "signed_out";
    else if (state === "disabled" || state === "signed_out") state = "idle";

    // Build per-account statuses combining selected accounts and any discovered remote accounts.
    const list: DriveAccountStatus[] = [];
    const seen = new Set<string>();
    const remoteAccounts = settings.enabled ? await listDriveAccounts() : [];
    const allNames = [...settings.accounts, ...remoteAccounts.map((r) => r.account)];
    for (const name of allNames) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const live = this.accountStatuses.get(key);
      if (live) {
        list.push({ ...live });
      } else {
        const files = settings.enabled ? await listDriveAccountFiles(name) : [];
        list.push({
          account: name,
          state: files.length > 0 ? "synced" : "idle",
          localFiles: 0,
          uploadedFiles: files.length,
          remoteOnlyFiles: 0,
          pendingUploads: 0,
          lastSyncedAt: remoteAccounts.find((r) => r.account.toLowerCase() === key)?.lastSyncedAt ?? null,
        });
      }
    }

    return {
      enabled: settings.enabled,
      state,
      auth,
      encryption: { ...keys, on: settings.encrypt, lockedFolders: settings.enabled ? this.lockedFolders : 0 },
      working: this.working ? { ...this.working } : null,
      accounts: list,
      cacheBytes,
      cacheLimitMB: settings.cacheLimitMB,
      lastSyncedAt: this.lastSyncedAt,
      retryAt: this.retryAt,
      error: this.error,
    };
  }
}

const DRIVE_ENGINE = Symbol.for("gather.drive.engine");

interface EngineHolder {
  home: string;
  engine: DriveSyncEngine;
}

export function getDriveEngine(): DriveSyncEngine {
  const holder = globalThis as unknown as Record<symbol, EngineHolder | undefined>;
  const home = gatherHome();
  const existing = holder[DRIVE_ENGINE];
  if (existing && existing.home === home) return existing.engine;
  const fresh: EngineHolder = { home, engine: new DriveSyncEngine() };
  holder[DRIVE_ENGINE] = fresh;
  return fresh.engine;
}

export async function startDriveEngineIfEnabled(): Promise<void> {
  const settings = await getDriveSettings();
  if (!settings.enabled) return;
  await getDriveEngine().start();
}

export async function stopDriveEngine(): Promise<void> {
  const holder = globalThis as unknown as Record<symbol, EngineHolder | undefined>;
  const existing = holder[DRIVE_ENGINE];
  if (existing) await existing.engine.stop();
  cancelDriveSignIn();
}
