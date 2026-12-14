import { z } from "zod";
import { mediaKindOf } from "./media-types";

export const DRIVE_CACHE_MIN_MB = 128;
export const DRIVE_CACHE_MAX_MB = 65_536;
const DRIVE_DEFAULT_ROOT_FOLDER = "grabberX";

const accounts = z.array(z.string().min(1).max(64));
const cacheLimitMB = z.number().int().min(DRIVE_CACHE_MIN_MB).max(DRIVE_CACHE_MAX_MB);

export const driveSettingsSchema = z.object({
  version: z.literal(1).default(1),
  /** Experimental feature: always off by default. Off means zero Drive code runs and zero network calls happen. */
  enabled: z.boolean().default(false),
  /** Account folder names chosen by the user to sync with Google Drive. */
  accounts: accounts.default([]),
  /** Local disk cache cap for Drive-only files, chunks, and thumbnails (MB). */
  cacheLimitMB: cacheLimitMB.default(2048),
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
  accounts: accounts.optional(),
  cacheLimitMB: cacheLimitMB.optional(),
});

export type DriveSettingsPatch = z.infer<typeof driveSettingsPatchSchema>;

export type DriveSyncState =
  | "disabled" | "signed_out" | "idle" | "syncing" | "paused" | "offline" | "rate_limited" | "expired" | "error";

type DriveAccountSyncState = Exclude<DriveSyncState, "disabled" | "signed_out"> | "synced";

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

interface DriveEncryptionStatus extends DriveKeyStatus {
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
 * Hard safety rule: ONLY media files are ever synced to Google Drive. `archive.sqlite3`, any SQLite database or
 * journal, `.part` files and dotfiles are NEVER uploaded or modified: none of them has a media extension.
 */
export function isDriveSyncableFile(name: string): boolean {
  return !name.startsWith(".") && mediaKindOf(name) !== null;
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

const ACCOUNT_STATE_TEXT: Partial<Record<DriveAccountSyncState, string>> = {
  syncing: "Syncing…",
  paused: "Paused",
  offline: "Offline",
  rate_limited: "Rate limited",
  expired: "Sign-in expired",
};

/** One account's row in the list of accounts to sync. */
export function describeDriveAccount(account: DriveAccountStatus | undefined, selected: boolean): string {
  if (!account) return selected ? "Waiting to sync" : "";
  if (account.state === "error") return account.error ?? "Error";
  const stateText = ACCOUNT_STATE_TEXT[account.state];
  if (stateText) return stateText;
  const counts = [
    [account.uploadedFiles, "on Drive"],
    [account.remoteOnlyFiles, "Drive-only"],
    [account.pendingUploads, "waiting"],
  ] as const;
  const parts = counts.filter(([n]) => n > 0).map(([n, what]) => `${n.toLocaleString()} ${what}`);
  return parts.join(" · ") || (selected ? "Ready" : "");
}

/** Plain-spoken status copy for Settings -> Drive. */
export function describeDriveStatus(status: DriveStatus): { headline: string; detail: string | null } {
  const say = (headline: string, detail: string | null = null) => ({ headline, detail });
  const { state, auth, encryption, working } = status;
  if (!status.enabled) return say("Google Drive sync is off.");
  if (auth.signingIn) return say("Waiting for Google sign-in…", "Finish signing in in your browser, then return here.");
  if (state === "expired" || auth.expired) {
    return say("Google sign-in expired.", "Sign in again to resume syncing and loading Drive-only files.");
  }
  if (!auth.connected) {
    const next = auth.hasClientId
      ? "Press Sign in with Google to connect your account."
      : "Add your Google OAuth Client ID below to sign in.";
    return say("Not signed in to Google Drive.", next);
  }
  if (state === "offline") {
    return say("Offline. Sync will resume when your connection returns.", "Already cached files still open while offline.");
  }
  if (state === "rate_limited") return say("Google Drive rate limit reached.", "Waiting briefly before trying again.");
  if (state === "paused") {
    return say("Paused while a download is running.", "Sync resumes automatically once the download finishes.");
  }
  if (state === "syncing") {
    if (!working) return say("Checking Google Drive…");
    const percent = working.percent === null ? "" : `, ${Math.round(working.percent * 100)}%`;
    const headline = `Syncing ${working.account} (${working.done} of ${working.total} files).`;
    return say(headline, `Uploading ${working.name}${percent}`);
  }
  if (state === "error" && status.error) return say("Sync ran into an error.", status.error);
  if (encryption.error) return say("The encryption key can't be read.", encryption.error);
  if (encryption.on && !encryption.keyId) {
    return encryption.lockedFolders > 0
      ? say("Encrypted files on Drive need their key.", "Enter the recovery key below to keep syncing.")
      : say("Set up encryption to start uploading.", "Create a key below, or enter one you saved.");
  }
  if (encryption.lockedFolders > 0) {
    return say("Some files on Drive need another key.", "Enter the recovery key they were encrypted with.");
  }
  const count = status.accounts.length;
  if (count === 0) return say("No accounts selected for Drive sync.", "Choose accounts below to start syncing.");
  const uploaded = status.accounts.reduce((sum, a) => sum + a.uploadedFiles, 0);
  const remoteOnly = status.accounts.reduce((sum, a) => sum + a.remoteOnlyFiles, 0);
  const parts = [`${count} ${count === 1 ? "account" : "accounts"} synced`, `${uploaded.toLocaleString()} on Drive`];
  if (remoteOnly > 0) parts.push(`${remoteOnly.toLocaleString()} Drive-only`);
  return say(`${parts.join(" · ")}.`);
}
