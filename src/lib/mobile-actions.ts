import { z } from "zod";
import { driveSettingsPatchSchema } from "@/lib/drive";
import { offlineSettingsPatchSchema } from "@/lib/offline";
import { SMOOTH_ID } from "@/lib/smooth-cache";

/** The switches in Settings → Phones that a phone's write needs; mirrors `DevicePermission` on the server. */
export type PhonePermission = "canDownload" | "canFavorite" | "canManageRuns" | "canManageFiles" | "canChangeSettings";
export type PhoneAccess = Record<PhonePermission, boolean>;

/** The switches in the order Settings → Phones lists them. */
export const DEVICE_PERMISSION_ORDER: readonly PhonePermission[] = [
  "canDownload",
  "canFavorite",
  "canManageRuns",
  "canManageFiles",
  "canChangeSettings",
];

export const NO_PHONE_ACCESS: PhoneAccess = {
  canDownload: false,
  canFavorite: false,
  canManageRuns: false,
  canManageFiles: false,
  canChangeSettings: false,
};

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
const mediaPath = z.string().min(1).max(1024);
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
  z.strictObject({ action: z.literal("account.update"), account: folder }),
  z.strictObject({ action: z.literal("accounts.update"), accounts: z.array(folder).min(1).max(1000).optional() }),
  z.strictObject({ action: z.literal("account.rename"), account: folder, to: folder }),
  z.strictObject({ action: z.literal("account.pause"), account: folder, paused: z.boolean() }),
  z.strictObject({
    action: z.literal("files.delete"),
    account: folder,
    paths: z.array(mediaPath).min(1, "Choose a file.").max(PHONE_DELETE_BATCH, "That is too many files at once."),
  }),
  z.strictObject({ action: z.literal("settings.save"), patch: phoneSettingsPatchSchema }),
  z.strictObject({ action: z.literal("offline.save"), patch: offlineSettingsPatchSchema }),
  // Signing in and the OAuth client stay on the PC: Google sends the sign-in back to the PC itself.
  z.strictObject({ action: z.literal("drive.save"), patch: driveSettingsPatchSchema.strict() }),
  z.strictObject({ action: z.literal("drive.sync") }),
  z.strictObject({ action: z.literal("drive.clearCache") }),
  // The PC's smoothed videos: copies it can make again, never the originals.
  z.strictObject({ action: z.literal("smooth.stop"), id: smoothId }),
  z.strictObject({ action: z.literal("smooth.delete"), id: smoothId }),
  z.strictObject({ action: z.literal("smooth.clear") }),
]);

export type PhoneAction = z.infer<typeof phoneActionSchema>;
export type PhoneActionName = PhoneAction["action"];

/** Starting a run is "Can start downloads"; changing what is already on the PC needs the switch for that kind of thing. */
export const PHONE_ACTION_PERMISSION: Record<PhoneActionName, PhonePermission> = {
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
  "account.pause": "canChangeSettings",
  "files.delete": "canManageFiles",
  "settings.save": "canChangeSettings",
  "offline.save": "canChangeSettings",
  "drive.save": "canChangeSettings",
  "drive.sync": "canChangeSettings",
  "drive.clearCache": "canChangeSettings",
  "smooth.stop": "canChangeSettings",
  "smooth.delete": "canChangeSettings",
  "smooth.clear": "canChangeSettings",
};

export const PHONE_PERMISSION_LABEL: Record<PhonePermission, string> = {
  canDownload: "Can start downloads",
  canFavorite: "Can change favorites",
  canManageRuns: "Can manage runs and history",
  canManageFiles: "Can delete and rename",
  canChangeSettings: "Can change settings",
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
      failed?: string[];
      /** `account.rename`: the folder's new name. */
      folder?: string;
    }
  | { ok: false; error: string };
