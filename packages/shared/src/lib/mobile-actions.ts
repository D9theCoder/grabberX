import { z } from "zod";
import type { PcLimits } from "./at-once";
import { driveSettingsPatchSchema } from "./drive";
import type { SplitResult } from "./site-split";
import { SMOOTH_ID } from "./smooth-cache";
import { SITE_IDS } from "./spec";
import { PC_CLEARABLE, PC_LIMITED } from "./storage";
import { updateLimitSchema } from "./update-limits";

/** The switches in Settings → Phones; mirrors `DevicePermission` on the server. `canUseDrive` is no phone write's. */
export type PhonePermission = "canDownload" | "canFavorite" | "canManageRuns" | "canManageFiles" | "canChangeSettings" | "canUseDrive";
/** `limits` is how much the PC takes from this phone at once. A PC that can't be reached, or from before it said, leaves it out. */
export type PhoneAccess = Record<PhonePermission, boolean> & { limits?: PcLimits };

export const PHONE_PERMISSION_LABEL: Record<PhonePermission, string> = {
  canDownload: "Can start downloads",
  canFavorite: "Can change favorites",
  canManageRuns: "Can manage runs and history",
  canManageFiles: "Can delete and rename",
  canChangeSettings: "Can change settings",
  canUseDrive: "Can view Google Drive away from the PC",
};

/** The switches in the order Settings → Phones lists them. */
export const DEVICE_PERMISSION_ORDER = Object.keys(PHONE_PERMISSION_LABEL) as readonly PhonePermission[];

export const NO_PHONE_ACCESS: PhoneAccess = Object.fromEntries(DEVICE_PERMISSION_ORDER.map((key) => [key, false])) as Record<PhonePermission, boolean>;

/** A phone deletes at most this many files in one request; a bigger selection goes in several. */
export const PHONE_DELETE_BATCH = 500;

/** The PC drops a bigger action request. */
export const PHONE_ACT_BODY_BYTES = 16 * 1024;

/** Splits a delete into requests the PC accepts. With long file names the size limit is reached before the count. */
export function phoneDeleteBatches(account: string, paths: readonly string[]): string[][] {
  const encoder = new TextEncoder();
  const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
  const empty = bytesOf({ action: "files.delete", account, paths: [] });
  const batches: string[][] = [];
  let batch: string[] = [];
  let bytes = empty;
  for (const path of paths) {
    // One more for the comma.
    const add = bytesOf(path) + 1;
    if (batch.length > 0 && (batch.length >= PHONE_DELETE_BATCH || bytes + add > PHONE_ACT_BODY_BYTES)) {
      batches.push(batch);
      batch = [];
      bytes = empty;
    }
    batch.push(path);
    bytes += add;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

const runId = z.string().trim().min(1, "Choose a run.").max(160, "That run doesn't exist.");
const folder = z.string().trim().min(1, "Choose an account.").max(64, "That folder name is too long.");
const smoothId = z.string().regex(SMOOTH_ID, "That video isn't listed.");

/**
 * The settings a phone may change. The gallery-dl path, the media folder, the folder layout and closing to the tray
 * stay on the PC: the first two pick a program and a folder on the PC, the others are the desktop window's.
 * The values are checked by the same schema the desktop's save uses.
 */
export const phoneSettingsPatchSchema = z
  .strictObject({
    cookies: z.unknown(),
    defaultMedia: z.unknown(),
    historyRetention: z.unknown(),
    concurrency: z.unknown(),
    schedule: z.unknown(),
    removeEmptyAccounts: z.unknown(),
  })
  .partial();

/**
 * Everything a phone may ask the PC to change through `POST /m/api/act`, beyond starting a download and favorites
 * (which keep their own routes). Each action names the switch it needs in `PHONE_ACTION_PERMISSION`.
 */
export const phoneActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("run.stop"), runId }),
  z.strictObject({ action: z.literal("run.again"), runId }),
  z.strictObject({ action: z.literal("run.delete"), runId }),
  z.strictObject({ action: z.literal("runs.retryFailed"), runIds: z.array(runId).max(200).optional() }),
  z.strictObject({ action: z.literal("runs.stopAll") }),
  z.strictObject({ action: z.literal("runs.clearQueue") }),
  z.strictObject({ action: z.literal("runs.clearHistory") }),
  // `limit`: only the newest files or a date window. An older PC refuses the field, so the phone says it needs an update.
  z.strictObject({ action: z.literal("account.update"), account: folder, limit: updateLimitSchema.optional() }),
  z.strictObject({ action: z.literal("accounts.update"), accounts: z.array(folder).min(1).max(1000).optional() }),
  z.strictObject({ action: z.literal("account.rename"), account: folder, to: folder }),
  // One folder per site, for a folder that holds more than one. `targets`: the new folders' names, by site.
  z.strictObject({ action: z.literal("account.split"), account: folder, targets: z.partialRecord(z.enum(SITE_IDS), folder).optional() }),
  // The whole folder, to the PC's Recycle Bin, and Undo for it.
  z.strictObject({ action: z.literal("account.delete"), account: folder }),
  z.strictObject({ action: z.literal("account.restore"), account: folder }),
  z.strictObject({ action: z.literal("account.pause"), account: folder, paused: z.boolean() }),
  // Looks for new posts without downloading them, as Check for updates does on the PC.
  z.strictObject({ action: z.literal("updates.check") }),
  z.strictObject({ action: z.literal("updates.stopCheck") }),
  z.strictObject({
    action: z.literal("files.delete"),
    account: folder,
    paths: z
      .array(z.string().min(1).max(1024))
      .min(1, "Choose a file.")
      .max(PHONE_DELETE_BATCH, "That is too many files at once."),
  }),
  // Undo after a delete: the same files, back from the PC's Recycle Bin.
  z.strictObject({
    action: z.literal("files.restore"),
    account: folder,
    paths: z
      .array(z.string().min(1).max(1024))
      .min(1, "Choose a file.")
      .max(PHONE_DELETE_BATCH, "That is too many files at once."),
  }),
  z.strictObject({ action: z.literal("settings.save"), patch: phoneSettingsPatchSchema }),
  // From a phone app before the automatic offline copies were removed (ADR-40): understood, so it gets a clear answer.
  z.strictObject({ action: z.literal("offline.save"), patch: z.unknown() }),
  z.strictObject({ action: z.literal("offline.retry") }),
  // Signing in and the OAuth client stay on the PC: Google sends the sign-in back to the PC itself.
  z.strictObject({ action: z.literal("drive.save"), patch: driveSettingsPatchSchema.strict() }),
  z.strictObject({ action: z.literal("drive.sync") }),
  z.strictObject({ action: z.literal("drive.clearCache") }),
  // The PC's smoothed videos: copies it can make again, never the originals.
  z.strictObject({ action: z.literal("smooth.stop"), id: smoothId }),
  z.strictObject({ action: z.literal("smooth.delete"), id: smoothId }),
  z.strictObject({ action: z.literal("smooth.clear") }),
  // One kind of thing the PC keeps to be quick, by itself. Never the library, its archives or a sign-in.
  z.strictObject({ action: z.literal("storage.clear"), id: z.enum(PC_CLEARABLE) }),
  z.strictObject({ action: z.literal("storage.limit"), id: z.enum(PC_LIMITED), limitMB: z.number().int().min(1).max(10_000_000) }),
  // Looks for copies and lookalikes across the PC's library, as Duplicates does there. It reads files and deletes nothing.
  z.strictObject({ action: z.literal("duplicates.scan") }),
]);

export type PhoneAction = z.infer<typeof phoneActionSchema>;

/** Starting a run is "Can start downloads"; changing what is already on the PC needs the switch for that kind of thing. */
export const PHONE_ACTION_PERMISSION: Record<PhoneAction["action"], PhonePermission> = {
  "run.stop": "canManageRuns",
  "run.again": "canDownload",
  "run.delete": "canManageRuns",
  "runs.retryFailed": "canDownload",
  "runs.stopAll": "canManageRuns",
  "runs.clearQueue": "canManageRuns",
  "runs.clearHistory": "canManageRuns",
  "account.update": "canDownload",
  "accounts.update": "canDownload",
  "account.rename": "canManageFiles",
  "account.split": "canManageFiles",
  "account.delete": "canManageFiles",
  "account.restore": "canManageFiles",
  "account.pause": "canChangeSettings",
  "updates.check": "canDownload",
  "updates.stopCheck": "canDownload",
  "files.delete": "canManageFiles",
  "files.restore": "canManageFiles",
  "settings.save": "canChangeSettings",
  "offline.save": "canChangeSettings",
  "offline.retry": "canChangeSettings",
  "drive.save": "canChangeSettings",
  "drive.sync": "canChangeSettings",
  "drive.clearCache": "canChangeSettings",
  "smooth.stop": "canChangeSettings",
  "smooth.delete": "canChangeSettings",
  "smooth.clear": "canChangeSettings",
  "storage.clear": "canChangeSettings",
  "storage.limit": "canChangeSettings",
  // The only reason to look is to delete the spares, which needs the same switch.
  "duplicates.scan": "canManageFiles",
};

export function phoneForbiddenMessage(permission: PhonePermission): string {
  return `This phone can't do that yet. Turn on "${PHONE_PERMISSION_LABEL[permission]}" for it in grabberX on the PC (Settings → Phones).`;
}

/** What `POST /m/api/act` answers with. */
export type PhoneActionResult =
  | {
      ok: true;
      runId?: string;
      started?: number;
      skipped?: number;
      count?: number;
      /** `files.delete`: the paths that went to the Recycle Bin and the ones that did not. */
      deleted?: string[];
      /** `files.delete`: that was the account's last file, and its folder went to the Recycle Bin too. */
      folderRemoved?: boolean;
      /** `files.restore`: the paths that came back from the Recycle Bin. */
      restored?: string[];
      failed?: string[];
      /** `account.rename`: the folder's new name. `account.delete` and `account.restore`: the folder. */
      folder?: string;
      /** `account.split`: what went where. */
      split?: SplitResult;
    }
  | { ok: false; error: string };
