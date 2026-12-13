import { z } from "zod";
import { mediaKindOf } from "@/lib/media-types";

export const DRIVE_CACHE_MIN_MB = 128;
export const DRIVE_CACHE_MAX_MB = 65_536;
export const DRIVE_DEFAULT_ROOT_FOLDER = "grabberX";

export const driveSettingsSchema = z.object({
  version: z.literal(1).default(1),
  /** Experimental feature: always off by default. Off means zero Drive code runs and zero network calls happen. */
  enabled: z.boolean().default(false),
  /** Account folder names chosen by the user to sync with Google Drive. */
  accounts: z.array(z.string().min(1).max(64)).default([]),
  /** Local disk cache cap for Drive-only files, chunks, and thumbnails (MB). */
  cacheLimitMB: z.number().int().min(DRIVE_CACHE_MIN_MB).max(DRIVE_CACHE_MAX_MB).default(2048),
  /** Top-level folder name inside Google Drive. */
  rootFolderName: z.string().min(1).max(64).default(DRIVE_DEFAULT_ROOT_FOLDER),
  /** Remembered Google Drive folder ID for the root folder, if created/discovered. */
  rootFolderId: z.string().min(1).nullable().default(null),
  /**
   * New uploads are encrypted on this PC first, and wait until there is a key. Changed only on the PC, so it is not
   * part of the patch a phone may send.
   */
  encrypt: z.boolean().default(true),
});

export type DriveSettings = z.infer<typeof driveSettingsSchema>;

export const DEFAULT_DRIVE_SETTINGS: DriveSettings = driveSettingsSchema.parse({});

export const driveSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  accounts: z.array(z.string().min(1).max(64)).optional(),
  cacheLimitMB: z.number().int().min(DRIVE_CACHE_MIN_MB).max(DRIVE_CACHE_MAX_MB).optional(),
});

export type DriveSettingsPatch = z.infer<typeof driveSettingsPatchSchema>;

export type DriveSyncState =
  | "disabled"
  | "signed_out"
  | "idle"
  | "syncing"
  | "paused"
  | "offline"
  | "rate_limited"
  | "expired"
  | "error";

export type DriveAccountSyncState = "idle" | "syncing" | "synced" | "paused" | "offline" | "rate_limited" | "expired" | "error";

export interface DriveAccountStatus {
  account: string;
  state: DriveAccountSyncState;
  localFiles: number;
  uploadedFiles: number;
  remoteOnlyFiles: number;
  pendingUploads: number;
  lastSyncedAt: number | null;
  error?: string;
}

export interface DriveAuthPublic {
  connected: boolean;
  expired: boolean;
  email?: string;
  displayName?: string;
  hasClientId: boolean;
  clientIdPreview?: string;
  hasClientSecret: boolean;
  signingIn: boolean;
  authUrl?: string;
}

export interface DriveWorking {
  account: string;
  path: string;
  name: string;
  done: number;
  total: number;
  percent: number | null;
}

/** What the PC knows about its encryption key. Never the key itself. */
export interface DriveKeyStatus {
  /** Names the key new uploads use; null while there is none. */
  keyId: string | null;
  /** The user has a copy of it outside this PC. */
  saved: boolean;
  error: string | null;
}

export interface DriveEncryptionStatus extends DriveKeyStatus {
  on: boolean;
  /** Encrypted folders on Drive whose key this PC doesn't have, as of the last pass. */
  lockedFolders: number;
}

export interface DriveStatus {
  enabled: boolean;
  state: DriveSyncState;
  auth: DriveAuthPublic;
  encryption: DriveEncryptionStatus;
  working: DriveWorking | null;
  accounts: DriveAccountStatus[];
  cacheBytes: number;
  cacheLimitMB: number;
  lastSyncedAt: number | null;
  retryAt: number | null;
  error: string | null;
}

export interface DriveFileEntry {
  fileId: string;
  account: string;
  /** Account-relative, "/"-separated path, e.g. "Image/1800000000000_1.jpg". */
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  kind: "image" | "video";
  width?: number;
  height?: number;
  duration?: number;
  thumbnailLink?: string;
  /** Present when the copy on Drive is encrypted. `size` stays the file's own size, not that of the copy. */
  sealed?: DriveSealedFile;
  syncedAt: number;
}

/** What is needed to open an encrypted copy without asking Drive for its header first. */
export interface DriveSealedFile {
  keyId: string;
  salt: string;
  blockBytes: number;
  /** Length of the sealed thumbnail after the header; 0 when there is none. */
  thumbBytes: number;
}

/**
 * Hard safety rule: ONLY media files are ever synced to Google Drive.
 * `archive.sqlite3`, any SQLite database/journal, `.part` files, and dotfiles are NEVER uploaded or modified.
 */
export function isDriveSyncableFile(name: string): boolean {
  if (!name || name.startsWith(".")) return false;
  const lower = name.toLowerCase();
  if (lower === "archive.sqlite3" || lower.endsWith(".sqlite3") || lower.endsWith(".sqlite3-wal") || lower.endsWith(".sqlite3-shm") || lower.endsWith(".part")) {
    return false;
  }
  return mediaKindOf(name) !== null;
}

/** What a phone is told about Google Drive: never the OAuth client, its secret or the sign-in link. */
export interface PhoneDrive {
  enabled: boolean;
  signedIn: boolean;
  email: string | null;
  cacheLimitMB: number;
  cacheBytes: number;
  headline: string;
  detail: string | null;
  accounts: Array<{ folder: string; selected: boolean; summary: string }>;
}

/** One account's row in the list of accounts to sync. */
export function describeDriveAccount(account: DriveAccountStatus | undefined, selected: boolean): string {
  if (!account) return selected ? "Waiting to sync" : "";
  if (account.state === "syncing") return "Syncing…";
  if (account.state === "paused") return "Paused";
  if (account.state === "offline") return "Offline";
  if (account.state === "rate_limited") return "Rate limited";
  if (account.state === "expired") return "Sign-in expired";
  if (account.state === "error") return account.error ?? "Error";
  const parts: string[] = [];
  if (account.uploadedFiles > 0) parts.push(`${account.uploadedFiles.toLocaleString()} on Drive`);
  if (account.remoteOnlyFiles > 0) parts.push(`${account.remoteOnlyFiles.toLocaleString()} Drive-only`);
  if (account.pendingUploads > 0) parts.push(`${account.pendingUploads.toLocaleString()} waiting`);
  if (parts.length === 0) return selected ? "Ready" : "";
  return parts.join(" · ");
}

/** Plain-spoken status copy for Settings -> Drive. */
export function describeDriveStatus(status: DriveStatus): { headline: string; detail: string | null } {
  if (!status.enabled) return { headline: "Google Drive sync is off.", detail: null };
  if (status.auth.signingIn) {
    return { headline: "Waiting for Google sign-in…", detail: "Finish signing in in your browser, then return here." };
  }
  if (status.state === "expired" || status.auth.expired) {
    return {
      headline: "Google sign-in expired.",
      detail: "Sign in again to resume syncing and loading Drive-only files.",
    };
  }
  if (!status.auth.connected) {
    return {
      headline: "Not signed in to Google Drive.",
      detail: status.auth.hasClientId ? "Press Sign in with Google to connect your account." : "Add your Google OAuth Client ID below to sign in.",
    };
  }
  if (status.state === "offline") {
    return {
      headline: "Offline. Sync will resume when your connection returns.",
      detail: "Already cached files still open while offline.",
    };
  }
  if (status.state === "rate_limited") {
    return {
      headline: "Google Drive rate limit reached.",
      detail: "Waiting briefly before trying again.",
    };
  }
  if (status.state === "paused") {
    return {
      headline: "Paused while a download is running.",
      detail: "Sync resumes automatically once the download finishes.",
    };
  }
  if (status.state === "syncing" && status.working) {
    return {
      headline: `Syncing ${status.working.account} (${status.working.done} of ${status.working.total} files).`,
      detail: status.working.percent !== null ? `Uploading ${status.working.name}, ${Math.round(status.working.percent * 100)}%` : `Uploading ${status.working.name}`,
    };
  }
  if (status.state === "syncing") {
    return { headline: "Checking Google Drive…", detail: null };
  }
  if (status.state === "error" && status.error) {
    return { headline: "Sync ran into an error.", detail: status.error };
  }
  const { encryption } = status;
  if (encryption.error) {
    return { headline: "The encryption key can't be read.", detail: encryption.error };
  }
  if (encryption.on && !encryption.keyId) {
    return encryption.lockedFolders > 0
      ? { headline: "Encrypted files on Drive need their key.", detail: "Enter the recovery key below to keep syncing." }
      : { headline: "Set up encryption to start uploading.", detail: "Create a key below, or enter one you saved." };
  }
  if (encryption.lockedFolders > 0) {
    return { headline: "Some files on Drive need another key.", detail: "Enter the recovery key they were encrypted with." };
  }
  if (status.accounts.length === 0) {
    return { headline: "No accounts selected for Drive sync.", detail: "Choose accounts below to start syncing." };
  }
  const uploaded = status.accounts.reduce((sum, a) => sum + a.uploadedFiles, 0);
  const remoteOnly = status.accounts.reduce((sum, a) => sum + a.remoteOnlyFiles, 0);
  const parts = [`${status.accounts.length} ${status.accounts.length === 1 ? "account" : "accounts"} synced`, `${uploaded.toLocaleString()} on Drive`];
  if (remoteOnly > 0) parts.push(`${remoteOnly.toLocaleString()} Drive-only`);
  return { headline: `${parts.join(" · ")}.`, detail: null };
}
