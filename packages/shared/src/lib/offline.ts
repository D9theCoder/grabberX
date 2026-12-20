import { z } from "zod";
import { compareNames } from "./post-info";
import type { DetectedLayout, SiteId } from "./spec";
import type { MediaKind } from "./media-types";

export const OFFLINE_THUMB_SIZE = 320;

/** `original` sends each file as it is; the others make smaller copies on the PC. */
export const OFFLINE_QUALITIES = ["original", "high", "balanced", "compact"] as const;
export type OfflineQuality = (typeof OFFLINE_QUALITIES)[number];

/**
 * Images are re-encoded only when that saves real space and stays above `ssimFloor` (1 is identical); videos only
 * when heavy: one at or under the `efficientKbps*` bitrate is copied as it is. `crf` is x264's constant quality,
 * lower being better and bigger.
 */
export const OFFLINE_QUALITY_SPECS = {
  original: {
    label: "Original",
    blurb: "The files themselves, untouched. Nothing is converted, so copies are ready at once and take the most room.",
    keep: true,
    imageMaxEdge: Infinity, avifQuality: 100, ssimFloor: 1,
    videoShortEdge: Infinity, crf: 0, maxKbps: Infinity, audioKbps: 0,
    efficientKbpsHd: Infinity, efficientKbpsSd: Infinity,
  },
  high: {
    keep: false,
    label: "Very high",
    blurb: "Looks the same as the original on a phone. Photos up to 3072 px, videos up to 1080p.",
    imageMaxEdge: 3072, avifQuality: 63, ssimFloor: 0.95,
    videoShortEdge: 1080, crf: 23, maxKbps: 8000, audioKbps: 128,
    efficientKbpsHd: 6500, efficientKbpsSd: 4000,
  },
  balanced: {
    keep: false,
    label: "Balanced",
    blurb: "Saves more space. Photos up to 2560 px, videos up to 1080p.",
    imageMaxEdge: 2560, avifQuality: 56, ssimFloor: 0.94,
    videoShortEdge: 1080, crf: 25, maxKbps: 5000, audioKbps: 112,
    efficientKbpsHd: 5000, efficientKbpsSd: 3000,
  },
  compact: {
    keep: false,
    label: "Compact",
    blurb: "Smallest files. Photos up to 1920 px, videos up to 720p.",
    imageMaxEdge: 1920, avifQuality: 48, ssimFloor: 0.92,
    videoShortEdge: 720, crf: 27, maxKbps: 2500, audioKbps: 96,
    efficientKbpsHd: 2800, efficientKbpsSd: 1800,
  },
} satisfies Record<OfflineQuality, unknown>;

export type OfflineQualitySpec = (typeof OFFLINE_QUALITY_SPECS)[OfflineQuality];

const whole = (min: number, max: number, low: string, high: string) => z.number().int().min(min, low).max(max, high);

/** Which files of an account the phone lists: all of them, the newest few, or those of the last few days. */
export const OFFLINE_SELECTIONS = ["all", "newest", "days"] as const;
export type OfflineSelection = (typeof OFFLINE_SELECTIONS)[number];

/** How favorites weigh in the copies: like any file, ahead of the rest, or nothing else. */
export const OFFLINE_FAVORITES = ["normal", "first", "only"] as const;
export type OfflineFavorites = (typeof OFFLINE_FAVORITES)[number];

/** Which files get the room first when not everything fits. */
export const OFFLINE_ORDERS = ["newest", "oldest", "smallest"] as const;
export type OfflineOrder = (typeof OFFLINE_ORDERS)[number];

/**
 * What one account does on the phones: `inherit` follows "Accounts to include", `copies` is listed with copies whatever
 * that says, `thumbs` is listed with thumbnails but no copies, `hidden` stays off the phones.
 */
export const OFFLINE_ACCOUNT_MODES = ["inherit", "copies", "thumbs", "hidden"] as const;
export type OfflineAccountMode = (typeof OFFLINE_ACCOUNT_MODES)[number];

export const OFFLINE_PRIORITIES = ["high", "normal", "low"] as const;
export type OfflinePriority = (typeof OFFLINE_PRIORITIES)[number];

export const OFFLINE_MEDIA = ["both", "images", "videos"] as const;
export type OfflineMedia = (typeof OFFLINE_MEDIA)[number];

const folderName = z.string().trim().min(1, "Choose an account.").max(64, "That folder name is too long.");

/** One account's own choices. What it leaves out follows the settings for every account. */
export const offlineAccountRuleSchema = z.strictObject({
  mode: z.enum(OFFLINE_ACCOUNT_MODES).default("inherit"),
  selection: z.enum(OFFLINE_SELECTIONS).optional(),
  newestCount: whole(1, 100000, "Use at least 1 file.", "Use 100,000 or fewer.").optional(),
  newestDays: whole(1, 3650, "Use at least 1 day.", "Use 3,650 days or fewer.").optional(),
  media: z.enum(OFFLINE_MEDIA).optional(),
  quality: z.enum(OFFLINE_QUALITIES).optional(),
  /** The most room this account's copies may take on a phone, in MB. */
  budgetMB: whole(1, 1000000, "Use at least 1 MB.", "Use 1,000,000 MB or less.").optional(),
  priority: z.enum(OFFLINE_PRIORITIES).optional(),
});
export type OfflineAccountRule = z.infer<typeof offlineAccountRuleSchema>;

const accountRules = z.record(folderName, offlineAccountRuleSchema).refine((rules) => Object.keys(rules).length <= 2000, "Too many account rules.");

/** The settings a patch may carry. The patch has no defaults, so it never resets what it doesn't name. */
const fields = {
  enabled: z.boolean(),
  accounts: z.union([z.literal("all"), z.array(folderName).max(1000)]),
  includeImages: z.boolean(),
  includeVideos: z.boolean(),
  selection: z.enum(OFFLINE_SELECTIONS),
  newestCount: whole(1, 100000, "Use at least 1 file.", "Use 100,000 or fewer."),
  newestDays: whole(1, 3650, "Use at least 1 day.", "Use 3,650 days or fewer."),
  quality: z.enum(OFFLINE_QUALITIES),
  phoneBudgetMB: whole(500, 1000000, "Use at least 500 MB.", "Use 1,000,000 MB or less."),
  pcCacheMB: whole(256, 1000000, "Use at least 256 MB.", "Use 1,000,000 MB or less."),
  onlyWhenPluggedIn: z.boolean(),
  pauseImages: z.boolean(),
  pauseVideos: z.boolean(),
  /** Encode every video on the graphics card, not only long ones: easier on the CPU, larger copies. */
  gpuAllVideos: z.boolean(),
  favorites: z.enum(OFFLINE_FAVORITES),
  order: z.enum(OFFLINE_ORDERS),
  /** Files bigger than this (the original, in MB) get no copy; 0 for no limit. */
  maxFileMB: whole(0, 100000, "Use 0 or more.", "Use 100,000 MB or less."),
  /** Videos longer than this (in minutes) get no copy; 0 for no limit. */
  maxVideoMinutes: whole(0, 10000, "Use 0 or more.", "Use 10,000 minutes or less."),
  /** Pictures prepared at the same time; 0 lets grabberX choose by the processor. */
  imageWorkers: whole(0, 8, "Use 0 or more.", "Use 8 or fewer."),
  videoWorkers: whole(1, 4, "Use at least 1.", "Use 4 or fewer."),
  /** Videos wait while a download runs, so the two don't share the disk and processor. */
  waitForDownloads: z.boolean(),
  accountRules,
};

/** `.gather/offline.json`. Version 1 and 2 files still load: missing keys take their defaults, unknown ones fall away. */
export const offlineSettingsSchema = z.object({
  version: z.literal(3).default(3),
  enabled: fields.enabled.default(false),
  accounts: fields.accounts.default("all"),
  includeImages: fields.includeImages.default(true),
  includeVideos: fields.includeVideos.default(true),
  selection: fields.selection.default("all"),
  newestCount: fields.newestCount.default(200),
  newestDays: fields.newestDays.default(30),
  quality: fields.quality.default("high"),
  phoneBudgetMB: fields.phoneBudgetMB.default(2000),
  pcCacheMB: fields.pcCacheMB.default(10000),
  onlyWhenPluggedIn: fields.onlyWhenPluggedIn.default(true),
  pauseImages: fields.pauseImages.default(false),
  pauseVideos: fields.pauseVideos.default(false),
  gpuAllVideos: fields.gpuAllVideos.default(false),
  favorites: fields.favorites.default("normal"),
  order: fields.order.default("newest"),
  maxFileMB: fields.maxFileMB.default(0),
  maxVideoMinutes: fields.maxVideoMinutes.default(0),
  imageWorkers: fields.imageWorkers.default(0),
  videoWorkers: fields.videoWorkers.default(1),
  waitForDownloads: fields.waitForDownloads.default(true),
  accountRules: fields.accountRules.default({}),
  /** Where the copies live; empty is the folder inside the app data folder. Not patchable: a phone never sets a path. */
  cacheDir: z.string().trim().max(500).default(""),
});

/**
 * A change. `accountRule` sets or (with `rule: null`) removes one account's rule and leaves the others, so two devices
 * changing different accounts don't undo each other; `accountRules` replaces them all, as an imported profile does.
 */
export const offlineSettingsPatchSchema = z
  .object({ ...fields, accountRule: z.strictObject({ folder: folderName, rule: offlineAccountRuleSchema.nullable() }) })
  .partial()
  .strict();
export type OfflineSettings = z.infer<typeof offlineSettingsSchema>;
export type OfflineSettingsPatch = z.infer<typeof offlineSettingsPatchSchema>;

/**
 * What a phone reads of the PC's offline settings: everything but the folder. A PC from before account rules sends only
 * the first six, so the rest are optional; the phone shows their controls only once they arrive.
 */
export const phoneOfflineSettingsSchema = z.object({
  enabled: z.boolean(),
  quality: z.enum(OFFLINE_QUALITIES).catch("high"),
  phoneBudgetMB: z.number(),
  pcCacheMB: z.number(),
  onlyWhenPluggedIn: z.boolean(),
  gpuAllVideos: z.boolean().optional(),
  accounts: fields.accounts.optional(),
  includeImages: z.boolean().optional(),
  includeVideos: z.boolean().optional(),
  pauseImages: z.boolean().optional(),
  pauseVideos: z.boolean().optional(),
  selection: z.enum(OFFLINE_SELECTIONS).optional().catch(undefined),
  newestCount: z.number().optional(),
  newestDays: z.number().optional(),
  favorites: z.enum(OFFLINE_FAVORITES).optional().catch(undefined),
  order: z.enum(OFFLINE_ORDERS).optional().catch(undefined),
  maxFileMB: z.number().optional(),
  maxVideoMinutes: z.number().optional(),
  imageWorkers: z.number().optional(),
  videoWorkers: z.number().optional(),
  waitForDownloads: z.boolean().optional(),
  accountRules: z.record(z.string(), offlineAccountRuleSchema.catch({ mode: "inherit" })).optional(),
});
export type PhoneOfflineSettings = z.infer<typeof phoneOfflineSettingsSchema>;

export const DEFAULT_OFFLINE_SETTINGS: OfflineSettings = offlineSettingsSchema.parse({});

export interface OfflineIndexAccount {
  /** The site the files came from, which decides how they group into posts. */
  site?: SiteId;
  /** Favorite post keys. */
  favorites?: string[];
  folder: string;
  layout: DetectedLayout;
  lastRunAt?: string;
  imageCount: number;
  videoCount: number;
  totalBytes: number;
}

export interface OfflineIndexFile {
  /** Stable key: `${account}/${relPath}` */
  id: string;
  account: string;
  /** Relative subfolder inside account, e.g. "Image", "Image/2025", "Video", or "" for flat. */
  folder: string;
  filename: string;
  kind: MediaKind;
  size: number;
  /** Integer ms timestamp (Math.floor(mtimeMs)). */
  mtime: number;
  /** File version tag matching etagOf: `${size.toString(16)}-${mtime.toString(16)}`. */
  v: string;
  width?: number;
  height?: number;
  duration?: number;
}

export interface OfflineIndexResponse {
  ok: true;
  enabled: boolean;
  version: string;
  generatedAt: string;
  incremental: boolean;
  accounts: OfflineIndexAccount[];
  files: OfflineIndexFile[];
  removed?: string[];
  totalFiles: number;
}

type OfflineCopyState = "ready" | "pending" | "failed";

/** One file the phone should keep a copy of. The server lists them newest first, within the phone's budget. */
export interface OfflinePlanEntry {
  id: string;
  account: string;
  /** Path inside the account. */
  path: string;
  v: string;
  kind: MediaKind;
  /** Exact byte size once ready, an estimate before. */
  bytes: number;
  state: OfflineCopyState;
  /** The copy's preset when the account has its own quality; otherwise the plan's preset for its kind. */
  preset?: string;
  /** Lower comes first (`planTierOf`). Absent from a PC before it, and for an ordinary file. */
  tier?: number;
}

export interface OfflinePlanTotals {
  planned: number;
  ready: number;
  pending: number;
  failed: number;
  readyBytes: number;
  pendingBytes: number;
}

export type OfflinePause = "all" | "images" | "videos" | "download" | "battery";

export interface OfflinePlanResponse {
  ok: true;
  enabled: boolean;
  /** Changes whenever the PC restarts, which resets `seq`. */
  epoch: string;
  seq: number;
  /** True when `entries` is the whole plan; false when it holds only what changed since the asked `seq`. */
  full: boolean;
  budgetBytes: number;
  entries: OfflinePlanEntry[];
  /** Ids that left the plan since the asked `seq` (only when `full` is false). */
  removed: string[];
  totals: OfflinePlanTotals;
  paused: OfflinePause | null;
  etaSeconds: number | null;
  ffmpeg: boolean;
  imagePreset?: string;
  videoPreset?: string;
  /** Which files get the room first within a tier. Absent from a PC before it: newest. */
  order?: OfflineOrder;
}

export interface OfflineEstimate {
  imageCount: number;
  videoCount: number;
  estimatedBytes: number;
  readyCount: number;
  readyBytes: number;
  overBudget: boolean;
}

export interface OfflineEncoderStatus {
  ffmpegAvailable: boolean;
  label: string;
}

export interface OfflineEngineStatus {
  enabled: boolean;
  running: boolean;
  paused: OfflinePause | null;
  totals: OfflinePlanTotals;
  working: { kind: MediaKind; name: string; percent: number | null }[];
  etaSeconds: number | null;
  cacheBytes: number;
  estimate: OfflineEstimate;
  encoder: OfflineEncoderStatus;
  /** The next few files waiting for a copy, in the order they will be made. */
  upNext?: { kind: MediaKind; name: string; account: string }[];
  /** Files the plan leaves out on purpose, by why. */
  skipped?: { size: number; length: number; favorites: number; account: number; budget: number };
}

type RuleSettings = Pick<OfflineSettings, "accounts"> & Partial<Pick<OfflineSettings, "accountRules">>;

// Rules are looked up for every file of a plan, by a name whose case may differ from the key's.
const ruleMaps = new WeakMap<object, Map<string, OfflineAccountRule>>();

/** The rule saved for `folder`, whatever the case of its name, or undefined. */
export function accountRuleOf(settings: Partial<Pick<OfflineSettings, "accountRules">>, folder: string): OfflineAccountRule | undefined {
  const rules = settings.accountRules;
  if (!rules) return undefined;
  let map = ruleMaps.get(rules);
  if (!map) {
    map = new Map(Object.entries(rules).map(([name, rule]) => [name.toLowerCase(), rule]));
    ruleMaps.set(rules, map);
  }
  return map.get(folder.toLowerCase());
}

/** Whether the phones list the account at all: chosen in "Accounts to include", or given a rule that says so. */
export function isAccountIncluded(settings: RuleSettings, folder: string): boolean {
  const mode = accountRuleOf(settings, folder)?.mode ?? "inherit";
  if (mode === "hidden") return false;
  if (mode !== "inherit") return true;
  if (settings.accounts === "all") return true;
  const target = folder.toLowerCase();
  return settings.accounts.some((name) => name.toLowerCase() === target);
}

export function isKindIncluded(
  settings: Pick<OfflineSettings, "includeImages" | "includeVideos">,
  kind: MediaKind,
): boolean {
  return kind === "image" ? settings.includeImages : settings.includeVideos;
}

/** One account's choices with every gap filled from the settings for all accounts. */
export interface EffectiveAccountRule {
  /** Listed on the phones. */
  listed: boolean;
  /** Listed with offline copies, not only thumbnails. */
  copies: boolean;
  selection: OfflineSelection;
  newestCount: number;
  newestDays: number;
  includeImages: boolean;
  includeVideos: boolean;
  quality: OfflineQuality;
  /** Null for no limit of its own. */
  budgetBytes: number | null;
  priority: OfflinePriority;
}

const MB = 1024 * 1024;

export function effectiveAccountRule(settings: OfflineSettings, folder: string): EffectiveAccountRule {
  const rule = accountRuleOf(settings, folder);
  const listed = isAccountIncluded(settings, folder);
  const media = rule?.media;
  return {
    listed,
    copies: listed && rule?.mode !== "thumbs",
    selection: rule?.selection ?? settings.selection,
    newestCount: rule?.newestCount ?? settings.newestCount,
    newestDays: rule?.newestDays ?? settings.newestDays,
    includeImages: media ? media !== "videos" : settings.includeImages,
    includeVideos: media ? media !== "images" : settings.includeVideos,
    quality: rule?.quality ?? settings.quality,
    budgetBytes: rule?.budgetMB ? rule.budgetMB * MB : null,
    priority: rule?.priority ?? "normal",
  };
}

/** Whether the phones list files of this kind from this account. */
export function isKindListed(settings: OfflineSettings, folder: string, kind: MediaKind): boolean {
  const rule = effectiveAccountRule(settings, folder);
  return rule.listed && (kind === "image" ? rule.includeImages : rule.includeVideos);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The files of one account the phones list, from all of its files, as its rule picks them. `dateOf` gives a file's
 * post date (from its name), falling back to its time on disk.
 */
export function selectAccountFiles<T extends Pick<OfflineIndexFile, "kind" | "filename" | "mtime" | "id">>(
  files: readonly T[],
  rule: EffectiveAccountRule,
  dateOf: (file: T) => number,
  now: number,
): T[] {
  if (!rule.listed) return [];
  const matching = files.filter((file) => (file.kind === "image" ? rule.includeImages : rule.includeVideos));
  if (rule.selection === "newest") return [...matching].sort(compareOfflineNewestFirst).slice(0, rule.newestCount);
  if (rule.selection === "days") {
    const since = now - rule.newestDays * DAY_MS;
    return matching.filter((file) => dateOf(file) >= since);
  }
  return matching;
}

/** Why a listed file gets no copy, or null when it may have one. */
export function copyRefusal(
  settings: Pick<OfflineSettings, "maxFileMB" | "maxVideoMinutes" | "favorites">,
  rule: Pick<EffectiveAccountRule, "copies">,
  file: Pick<OfflineIndexFile, "kind" | "size" | "duration">,
  favorite: boolean,
): "account" | "size" | "length" | "favorites" | null {
  if (!rule.copies) return "account";
  if (settings.favorites === "only" && !favorite) return "favorites";
  if (settings.maxFileMB > 0 && file.size > settings.maxFileMB * MB) return "size";
  if (settings.maxVideoMinutes > 0 && file.kind === "video" && (file.duration ?? 0) > settings.maxVideoMinutes * 60) return "length";
  return null;
}

/**
 * The order the room goes in: lower first. Favorites ahead of the rest when the settings say so, then accounts by their
 * priority. The phone sorts by it too, so the copies arrive in the order they were planned.
 */
export function planTierOf(
  settings: Pick<OfflineSettings, "favorites">,
  rule: Pick<EffectiveAccountRule, "priority">,
  favorite: boolean,
): number {
  const account = rule.priority === "high" ? 1 : rule.priority === "low" ? 3 : 2;
  return settings.favorites === "first" && favorite ? 0 : account;
}

/** What each account mode is called on both apps. */
export const OFFLINE_ACCOUNT_MODE_LABELS: Record<OfflineAccountMode, string> = {
  inherit: "Follow the settings",
  copies: "Copies",
  thumbs: "Thumbnails only",
  hidden: "Not on phones",
};

/** One line on an account's own choices, for its row in Settings. */
export function describeAccountRule(rule: OfflineAccountRule | undefined): string {
  if (!rule) return "Follows the settings above.";
  if (rule.mode === "hidden") return "Not listed on phones.";
  const parts: string[] = [];
  if (rule.mode === "thumbs") parts.push("Thumbnails only");
  else if (rule.mode === "copies") parts.push("Always with copies");
  if (rule.mode !== "thumbs" && rule.quality) parts.push(OFFLINE_QUALITY_SPECS[rule.quality].label);
  if (rule.media === "images") parts.push("pictures only");
  if (rule.media === "videos") parts.push("videos only");
  if (rule.selection === "all") parts.push("all files");
  if (rule.selection === "newest") parts.push(rule.newestCount ? `newest ${rule.newestCount.toLocaleString("en-US")}` : "the newest");
  if (rule.selection === "days") parts.push(rule.newestDays ? `last ${rule.newestDays.toLocaleString("en-US")} days` : "the last few days");
  if (rule.mode !== "thumbs" && rule.budgetMB) parts.push(`up to ${rule.budgetMB.toLocaleString("en-US")} MB`);
  if (rule.mode !== "thumbs" && rule.priority && rule.priority !== "normal") parts.push(`${rule.priority} priority`);
  if (parts.length === 0) return "Follows the settings above.";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The tier a plan entry has when the PC doesn't say: an ordinary account's. */
export const DEFAULT_PLAN_TIER = 2;

/** Changes whenever how a copy is made changes, so a better encoder setup makes new copies instead of keeping old ones. */
export function offlinePresetId(kind: MediaKind, quality: OfflineQuality): string {
  return `${kind === "image" ? "img" : "vid"}-v2-${quality}`;
}

export function offlineRelPath(folder: string, filename: string): string {
  return folder ? `${folder}/${filename}` : filename;
}

export function offlineFileId(account: string, folder: string, filename: string): string {
  return `${account}/${offlineRelPath(folder, filename)}`;
}

/** Deterministic newest-first ordering across files (tweet_id filename descending, then mtime, then id). */
export function compareOfflineNewestFirst(
  a: Pick<OfflineIndexFile, "filename" | "mtime" | "id">,
  b: Pick<OfflineIndexFile, "filename" | "mtime" | "id">,
): number {
  return compareNames(b.filename, a.filename) || b.mtime - a.mtime || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A video this many pixels over the quality's short edge (1088 for 1080p, from macroblock rounding) is not worth re-encoding. */
export const OFFLINE_SIZE_TOLERANCE = 8;

const TINY_IMAGE_BYTES = 48 * 1024;
const MIN_IMAGE_BYTES = 6 * 1024;

/** A guess at a copy's size before it is made, for the plan and the Settings summary. */
export function estimateOfflineBytes(
  file: Pick<OfflineIndexFile, "kind" | "size" | "width" | "height" | "duration">,
  quality: OfflineQuality,
): number {
  const { size, width, height, duration } = file;
  if (size <= 0) return 0;
  const spec = OFFLINE_QUALITY_SPECS[quality];
  if (spec.keep) return size;
  if (file.kind === "image") {
    if (size <= TINY_IMAGE_BYTES) return size;
    const longest = width && height ? Math.max(width, height) : 0;
    const scale = longest > spec.imageMaxEdge ? (spec.imageMaxEdge / longest) ** 2 : 1;
    return Math.max(MIN_IMAGE_BYTES, Math.min(size, Math.round(size * scale * 0.45)));
  }
  if (!duration || duration <= 0) return Math.min(size, Math.round(size * 0.5));
  const sourceKbps = (size * 8) / 1000 / duration;
  const shortEdge = width && height ? Math.min(width, height) : 720;
  const efficient = shortEdge > 720 ? spec.efficientKbpsHd : spec.efficientKbpsSd;
  if (shortEdge <= spec.videoShortEdge + OFFLINE_SIZE_TOLERANCE && sourceKbps <= efficient) return size;
  const target = Math.min(spec.maxKbps * 0.6, sourceKbps * 0.35);
  return Math.max(1, Math.min(size, Math.round((target + spec.audioKbps) * 125 * duration)));
}

const offlineUrl = (route: "thumb" | "file", account: string, folder: string, filename: string, version: string) =>
  `/m/api/offline/${route}?${new URLSearchParams({ account, path: offlineRelPath(folder, filename), v: version })}`;

export function offlineThumbUrl(account: string, folder: string, filename: string, version: string): string {
  return offlineUrl("thumb", account, folder, filename, version);
}

/** Request URLs, and Cache Storage keys, of a file's 320 px thumbnail and offline copy. */
export function offlineFileUrl(account: string, folder: string, filename: string, version: string): string {
  return offlineUrl("file", account, folder, filename, version);
}

/** What `keptCopyUrl` answers with besides its status. A PC from before that address sends none. */
export const KEPT_COPY_HEADER = "x-grabberx-copy";
export const KEPT_COPY_STATES = ["ready", "preparing", "refused", "changed", "missing"] as const;
export type KeptCopyState = (typeof KEPT_COPY_STATES)[number];

/** One file in a quality the phone's owner picked for it, whatever the offline copies' own settings say. */
export function keptCopyUrl(file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">, quality: OfflineQuality): string {
  return `/m/api/media/copy?${new URLSearchParams({ account: file.account, path: offlineRelPath(file.folder, file.filename), v: file.v, quality })}`;
}

/** The settings an offline profile carries: what to save and how, never on/off, pauses or where the copies live. */
const PROFILE_KEYS = [
  "accounts",
  "includeImages",
  "includeVideos",
  "selection",
  "newestCount",
  "newestDays",
  "quality",
  "phoneBudgetMB",
  "pcCacheMB",
  "onlyWhenPluggedIn",
  "gpuAllVideos",
  "favorites",
  "order",
  "maxFileMB",
  "maxVideoMinutes",
  "imageWorkers",
  "videoWorkers",
  "waitForDownloads",
  "accountRules",
] as const satisfies ReadonlyArray<keyof OfflineSettings>;

const PROFILE_MARK = "grabberX offline profile";

/** The settings as a profile to keep or move to another PC, as pretty JSON. */
export function offlineProfileText(settings: OfflineSettings): string {
  const picked = Object.fromEntries(PROFILE_KEYS.map((key) => [key, settings[key]]));
  return `${JSON.stringify({ kind: PROFILE_MARK, version: 1, settings: picked }, null, 2)}\n`;
}

/**
 * The change an exported profile makes, or why it can't be used. Settings it doesn't name stay as they are; one that
 * isn't valid any more is left out rather than refusing the rest.
 */
export function parseOfflineProfile(text: string): { patch: OfflineSettingsPatch; ignored: number } | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: "That isn't a grabberX offline profile." };
  }
  const record = (typeof json === "object" && json !== null ? json : {}) as { kind?: unknown; settings?: unknown };
  if (record.kind !== PROFILE_MARK || typeof record.settings !== "object" || record.settings === null) {
    return { error: "That isn't a grabberX offline profile." };
  }
  const settings = record.settings as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  let ignored = 0;
  for (const key of PROFILE_KEYS) {
    if (!(key in settings)) continue;
    const parsed = offlineSettingsPatchSchema.shape[key].safeParse(settings[key]);
    if (parsed.success) patch[key] = parsed.data;
    else ignored += 1;
  }
  if (Object.keys(patch).length === 0) return { error: "That profile has no settings grabberX can use." };
  return { patch: patch as OfflineSettingsPatch, ignored };
}

export interface OfflinePreset {
  id: string;
  label: string;
  blurb: string;
  /** What it sets. Accounts' own rules, the limits and pauses stay as they are. */
  patch: OfflineSettingsPatch;
}

/** Starting points that set several settings at once. Each can be changed afterwards. */
export const OFFLINE_PRESETS: readonly OfflinePreset[] = [
  {
    id: "everything",
    label: "Everything, as is",
    blurb: "Every file of every account, untouched, newest first.",
    patch: { selection: "all", includeImages: true, includeVideos: true, quality: "original", favorites: "normal", order: "newest", maxFileMB: 0, maxVideoMinutes: 0 },
  },
  {
    id: "standard",
    label: "Standard",
    blurb: "Every file in a copy that looks the same on a phone, newest first. grabberX's own choice.",
    patch: { selection: "all", includeImages: true, includeVideos: true, quality: "high", favorites: "normal", order: "newest", maxFileMB: 0, maxVideoMinutes: 0 },
  },
  {
    id: "favorites",
    label: "Favorites first",
    blurb: "Every file, with your favorites saved before anything else.",
    patch: { selection: "all", quality: "high", favorites: "first", order: "newest" },
  },
  {
    id: "recent",
    label: "Last 30 days",
    blurb: "What was posted in the last month, favorites first.",
    patch: { selection: "days", newestDays: 30, favorites: "first", order: "newest" },
  },
  {
    id: "light",
    label: "Light",
    blurb: "The newest 200 of each account in small copies, no videos over 10 minutes.",
    patch: { selection: "newest", newestCount: 200, quality: "compact", favorites: "first", maxVideoMinutes: 10 },
  },
  {
    id: "favorites-only",
    label: "Favorites only",
    blurb: "Copies of your favorites and nothing else. Every file still has its thumbnail.",
    patch: { selection: "all", favorites: "only", quality: "high" },
  },
];
