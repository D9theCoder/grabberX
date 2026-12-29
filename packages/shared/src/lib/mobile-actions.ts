import { z } from "zod";
import type { PcLimits } from "./at-once";
import { driveSettingsPatchSchema } from "./drive";
import type { SplitResult } from "./site-split";
import { SMOOTH_ID } from "./smooth-cache";
import { SITE_IDS } from "./spec";
import type { SiteId } from "./spec";
import { PC_CLEARABLE, PC_LIMITED } from "./storage";
import { updateLimitSchema } from "./update-limits";
import { takePatchSchema } from "./update-take";

/** The switches in Settings → Phones; mirrors `DevicePermission` on the server. `canUseDrive` is no phone write's. */
export type PhonePermission = "canDownload" | "canFavorite" | "canManageRuns" | "canManageFiles" | "canAddFiles" | "canChangeSettings" | "canUseDrive";
/**
 * `limits` is how much the PC takes from this phone at once. A PC that can't be reached, or from before it said, leaves it out.
 * `tooOldToAdd`: the PC is from before it took files from a phone, so there is no switch to turn on there.
 * `tooOldForStories`: it is from before TikTok was a site and stories could be downloaded (ADR-46).
 */
export type PhoneAccess = Record<PhonePermission, boolean> & { limits?: PcLimits; tooOldToAdd?: boolean; tooOldForStories?: boolean };

/** What this version understands that the ones before it didn't. A phone says so with each request, the PC with its access. */
export const PHONE_KNOWS = ["tiktok", "stories"] as const;
export const PHONE_KNOWS_HEADER = "x-grabberx-knows";

export const PHONE_PERMISSION_LABEL: Record<PhonePermission, string> = {
  canDownload: "Can start downloads",
  canFavorite: "Can change favorites",
  canManageRuns: "Can manage runs and history",
  canManageFiles: "Can delete and rename",
  canAddFiles: "Can add folders and files",
  canChangeSettings: "Can change settings",
  canUseDrive: "Can view Google Drive away from the PC",
};

/** The switches in the order Settings → Phones lists them. */
export const DEVICE_PERMISSION_ORDER = Object.keys(PHONE_PERMISSION_LABEL) as readonly PhonePermission[];

export const NO_PHONE_ACCESS: PhoneAccess = Object.fromEntries(DEVICE_PERMISSION_ORDER.map((key) => [key, false])) as Record<PhonePermission, boolean>;

/** A phone deletes at most this many files in one request; a bigger selection goes in several. */
export const PHONE_DELETE_BATCH = 500;

/** Posts a phone says it saw in one request; more go in several. */
export const PHONE_SEEN_BATCH = 200;

/** The PC drops a bigger action request. */
export const PHONE_ACT_BODY_BYTES = 16 * 1024;

const runId = z.string().trim().min(1, "Choose a run.").max(160, "That run doesn't exist.");
const folder = z.string().trim().min(1, "Choose an account.").max(64, "That folder name is too long.");
/** One transfer of a file, as the phone names it. */
const uploadId = z.string().regex(/^[0-9a-f]{32}$/, "That file isn't being sent.");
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
    storyUpdates: z.unknown(),
    saveCaptions: z.unknown(),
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
  // `limit`: only the newest files or a date window. `take`: what to change about what it gets. An older PC refuses a
  // field it doesn't know, so the phone says it needs an update.
  z.strictObject({ action: z.literal("account.update"), account: folder, limit: updateLimitSchema.optional(), take: takePatchSchema.optional() }),
  z.strictObject({
    action: z.literal("accounts.update"),
    accounts: z.array(folder).min(1).max(1000).optional(),
    limit: updateLimitSchema.optional(),
    take: takePatchSchema.optional(),
  }),
  // What the updates of these accounts get from now on. It starts none.
  z.strictObject({ action: z.literal("accounts.take"), accounts: z.array(folder).min(1).max(1000), take: takePatchSchema }),
  z.strictObject({ action: z.literal("account.rename"), account: folder, to: folder }),
  // Which account an album's updates get. Its folder keeps its name. A PC from before this names no account in its answers.
  z.strictObject({ action: z.literal("account.set"), account: folder, linked: z.strictObject({ site: z.enum(SITE_IDS), account: z.string().max(2048) }) }),
  // One folder per site, for a folder that holds more than one. `targets`: the new folders' names, by site.
  z.strictObject({ action: z.literal("account.split"), account: folder, targets: z.partialRecord(z.enum(SITE_IDS), folder).optional() }),
  // The whole folder, to the PC's Recycle Bin, and Undo for it.
  z.strictObject({ action: z.literal("account.delete"), account: folder }),
  z.strictObject({ action: z.literal("account.restore"), account: folder }),
  z.strictObject({ action: z.literal("account.pause"), account: folder, paused: z.boolean() }),
  // A folder for photos and videos of the phone's own, with or without an account behind it (ADR-45). The PC checks the
  // name and the account as it does for its own New folder. Its files follow through `POST /m/api/own/file`.
  z.strictObject({
    action: z.literal("own.create"),
    folder: z.string().max(200),
    linked: z.strictObject({ site: z.enum(SITE_IDS), account: z.string().max(2048) }).optional(),
  }),
  // Takes back a folder a phone just made, when none of its files arrived.
  z.strictObject({ action: z.literal("own.discard"), account: folder }),
  // The half of a file whose sending was stopped.
  z.strictObject({ action: z.literal("own.drop"), account: folder, upload: uploadId }),
  // Looks for new posts without downloading them, as Check for updates does on the PC.
  z.strictObject({ action: z.literal("updates.check") }),
  // Only the accounts the last check couldn't answer for. An older PC refuses it.
  z.strictObject({ action: z.literal("updates.recheck") }),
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
  // Which files deleted on the PC this phone still has of its own, so Google Drive keeps those. `held`: places in the list
  // that came with `stamp`. An older PC refuses it.
  z.strictObject({ action: z.literal("drive.removals"), stamp: z.string().max(64).optional(), held: z.array(z.number().int().min(0).max(1000)).max(1000).optional() }),
  // The PC's smoothed videos: copies it can make again, never the originals.
  z.strictObject({ action: z.literal("smooth.stop"), id: smoothId }),
  z.strictObject({ action: z.literal("smooth.delete"), id: smoothId }),
  z.strictObject({ action: z.literal("smooth.clear") }),
  // One kind of thing the PC keeps to be quick, by itself. Never the library, its archives or a sign-in.
  z.strictObject({ action: z.literal("storage.clear"), id: z.enum(PC_CLEARABLE) }),
  z.strictObject({ action: z.literal("storage.limit"), id: z.enum(PC_LIMITED), limitMB: z.number().int().min(1).max(10_000_000) }),
  // Looks for copies and lookalikes across the PC's library, as Duplicates does there. It reads files and deletes nothing.
  z.strictObject({ action: z.literal("duplicates.scan") }),
  // Asks the sites for the captions of older posts, as Get captions does on the PC. It downloads no files.
  z.strictObject({ action: z.literal("captions.get") }),
  z.strictObject({ action: z.literal("captions.stop") }),
  // Posts looked at on the phone, so New on the PC doesn't show them again. `at` is when, by the phone's clock.
  z.strictObject({
    action: z.literal("posts.seen"),
    seen: z.array(z.strictObject({ account: folder, keys: z.array(z.string().min(1).max(1024)).min(1).max(PHONE_SEEN_BATCH), at: z.number().int().min(0) })).min(1).max(PHONE_SEEN_BATCH),
  }),
  z.strictObject({ action: z.literal("posts.allSeen") }),
  // Undo for it. `at` came with its answer.
  z.strictObject({ action: z.literal("posts.undoAllSeen"), at: z.number().int().min(0) }),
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
  "accounts.take": "canDownload",
  "account.rename": "canManageFiles",
  "account.set": "canManageFiles",
  "account.split": "canManageFiles",
  "account.delete": "canManageFiles",
  "account.restore": "canManageFiles",
  "account.pause": "canChangeSettings",
  "own.create": "canAddFiles",
  "own.discard": "canAddFiles",
  "own.drop": "canAddFiles",
  "updates.check": "canDownload",
  "updates.recheck": "canDownload",
  "updates.stopCheck": "canDownload",
  "files.delete": "canManageFiles",
  "files.restore": "canManageFiles",
  "settings.save": "canChangeSettings",
  "offline.save": "canChangeSettings",
  "offline.retry": "canChangeSettings",
  "drive.save": "canChangeSettings",
  "drive.sync": "canChangeSettings",
  "drive.clearCache": "canChangeSettings",
  // Only a phone that downloads has files of its own.
  "drive.removals": "canDownload",
  "smooth.stop": "canChangeSettings",
  "smooth.delete": "canChangeSettings",
  "smooth.clear": "canChangeSettings",
  "storage.clear": "canChangeSettings",
  "storage.limit": "canChangeSettings",
  // The only reason to look is to delete the spares, which needs the same switch.
  "duplicates.scan": "canManageFiles",
  "captions.get": "canDownload",
  "captions.stop": "canDownload",
  // Marks of the gallery, as favorites are.
  "posts.seen": "canFavorite",
  "posts.allSeen": "canFavorite",
  "posts.undoAllSeen": "canFavorite",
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
      /** `runs.clearHistory`: runs that are over but whose record Windows didn't let go. */
      kept?: number;
      /** `files.delete`: the paths that went to the Recycle Bin and the ones that did not. */
      deleted?: string[];
      /** `files.delete`: that was the account's last file, and its folder went to the Recycle Bin too. */
      folderRemoved?: boolean;
      /** `files.restore`: the paths that came back from the Recycle Bin. */
      restored?: string[];
      failed?: string[];
      /** `drive.removals`: the next files to look for on the phone, none when it has said all. */
      removals?: { stamp: string; ids: string[] };
      /** `own.create`: the new folder. `account.rename`: the folder's new name. `account.delete` and `account.restore`: the folder. */
      folder?: string;
      /** `account.set`: the account, and whether the next update reads all of it. */
      linked?: { site: SiteId; account: string };
      reads?: "all";
      /** `posts.allSeen`: what Undo needs. */
      at?: number;
      /** `account.split`: what went where. */
      split?: SplitResult;
    }
  | {
      ok: false;
      error: string;
      /** `own.create` and `account.set`: the account is why, so the reason belongs under its field. */
      field?: "account";
    };
