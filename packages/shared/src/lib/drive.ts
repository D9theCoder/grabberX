import { z } from "zod";
import { mediaKindOf } from "./media-types";

export const DRIVE_CACHE_MIN_MB = 128;
export const DRIVE_CACHE_MAX_MB = 65_536;
export const DRIVE_UPLOADS_MIN = 1;
/**
 * Less than the 128 of the phone's own transfers: Google allows one person about 6,500 new files a minute, which 128 small
 * ones at once can pass, and it refuses sooner than that when it is busy (ADR-21).
 */
export const DRIVE_UPLOADS_MAX = 32;
/** What a PC takes that doesn't say (`PhoneDrive.uploadsMax`). */
export const DRIVE_UPLOADS_MAX_BEFORE = 8;
const DRIVE_DEFAULT_ROOT_FOLDER = "grabberX";

const accounts = z.array(z.string().min(1).max(64));
const cacheLimitMB = z.number().int().min(DRIVE_CACHE_MIN_MB).max(DRIVE_CACHE_MAX_MB);
const uploadConcurrency = z.number().int().min(DRIVE_UPLOADS_MIN).max(DRIVE_UPLOADS_MAX);

export const driveSettingsSchema = z.object({
  version: z.literal(1).default(1),
  /** Experimental feature: always off by default. Off means zero Drive code runs and zero network calls happen. */
  enabled: z.boolean().default(false),
  /** Account folder names chosen by the user to sync with Google Drive. */
  accounts: accounts.default([]),
  /** Local disk cache cap for Drive-only files, chunks, and thumbnails (MB). */
  cacheLimitMB: cacheLimitMB.default(2048),
  /**
   * Drive-only accounts kept whole on this PC, to open with no network: every file is downloaded once, and what is
   * kept takes no room from the cache limit and is never pruned.
   */
  keepOnPc: accounts.default([]),
  /** Files uploaded at the same time. Large ones are held to fewer (`engine.ts`). */
  uploadConcurrency: uploadConcurrency.default(4),
  /** The user stopped uploading for now. What is on Drive still opens. */
  paused: z.boolean().default(false),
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
  keepOnPc: accounts.optional(),
  cacheLimitMB: cacheLimitMB.optional(),
  uploadConcurrency: uploadConcurrency.optional(),
  paused: z.boolean().optional(),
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
  /** Of the named file, from 0 to 1. Null for a small one, which goes up whole. */
  percent: number | null;
  /** Files on their way besides the named one. */
  others: number;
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
  /** By the user. `state` is "paused" only while a download holds the uploads. */
  paused: boolean;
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
  /** The Drive-only accounts kept whole on this PC: how many of their files are here. */
  keep?: { total: number; done: number; running: boolean; failed: number };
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
  /** Missing from a PC that doesn't have the setting yet. */
  uploadConcurrency?: number;
  /** The most it can be set to. Missing from a PC that takes no more than `DRIVE_UPLOADS_MAX_BEFORE`. */
  uploadsMax?: number;
  paused?: boolean;
  sync?: DriveSyncView;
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
  if (status.paused) return say("Paused.", "Nothing is uploaded until you resume. Files already on Drive still open.");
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
  if (encryption.on && !encryption.saved) {
    return say("Save your recovery key to start uploading.", "Encrypted uploads wait until you've saved it, so this backup can be opened even if this PC's data is lost.");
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

/** What the sync status shows, on the PC and on a phone. */
export interface DriveSyncView {
  headline: string;
  detail: string | null;
  failed: boolean;
  /** The file on its way, while there is one; it takes the detail's place. */
  activity: string | null;
  /** Of the account in the headline. */
  progress: { done: number; total: number; fraction: number } | null;
  /** Over every account. */
  counts: { onDrive: number; waiting: number; driveOnly: number };
}

export function driveSyncView(status: DriveStatus): DriveSyncView {
  const sum = (count: (account: DriveAccountStatus) => number) => status.accounts.reduce((total, account) => total + count(account), 0);
  const { headline, detail } = describeDriveStatus(status);
  const view: DriveSyncView = {
    headline: headline.replace(/\.$/, ""),
    detail,
    failed: false,
    activity: null,
    progress: null,
    counts: {
      onDrive: sum((account) => account.uploadedFiles),
      waiting: sum((account) => account.pendingUploads),
      driveOnly: sum((account) => account.remoteOnlyFiles),
    },
  };
  const { state, auth, encryption, working } = status;
  if (!status.enabled || !auth.connected || auth.expired || auth.signingIn || status.paused) return view;
  if (state === "error" && status.error) return { ...view, failed: true };
  if (state === "syncing" && working) {
    const { done, total, percent, others } = working;
    return {
      ...view,
      headline: `Syncing ${working.account}`,
      detail: null,
      activity: `${working.name}${percent === null ? "" : `, ${Math.floor(percent * 100)}%`}${others > 0 ? ` (+${others} more)` : ""}`,
      progress: { done, total, fraction: total > 0 ? Math.min(1, (done + (percent ?? 0)) / total) : 0 },
    };
  }
  const ready = state === "idle" && !encryption.error && encryption.lockedFolders === 0 && !(encryption.on && !(encryption.keyId && encryption.saved));
  if (!ready || status.accounts.length === 0) return view;
  const accounts = status.accounts.length;
  return { ...view, headline: "Up to date", detail: `${accounts} ${accounts === 1 ? "account" : "accounts"} on Google Drive.` };
}
