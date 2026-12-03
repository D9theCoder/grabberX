import { z } from "zod";
import type { DetectedLayout, SiteId } from "@/lib/spec";
import type { MediaKind } from "@/components/gallery/types";

export const OFFLINE_SHELL_CACHE = "gather-m-shell-v3";
export const OFFLINE_THUMBS_CACHE = "gather-m-offline-thumbs-v1";
/** Cache Storage bucket for the phone-sized offline copies. v1 held copies made by the old, lossy presets. */
export const OFFLINE_FILES_CACHE = "gather-m-offline-files-v2";
export const OFFLINE_LEGACY_FILES_CACHES = ["gather-m-offline-files-v1"] as const;

export const OFFLINE_DB_NAME = "gather-m-offline";
export const OFFLINE_DB_VERSION = 2;

export const OFFLINE_THUMB_SIZE = 320;

export const offlineAccountListSchema = z.union([
  z.literal("all"),
  z.array(z.string().trim().min(1, "Choose an account.").max(64, "That folder name is too long.")).max(1000),
]);

export const offlineSelectionSchema = z.enum(["all", "newest"]);

export const OFFLINE_QUALITIES = ["high", "balanced", "compact"] as const;
export const offlineQualitySchema = z.enum(OFFLINE_QUALITIES);
export type OfflineQuality = z.infer<typeof offlineQualitySchema>;

/**
 * What a quality level means. Images are only resized and re-encoded when that saves real space and stays above
 * `ssimFloor` (1 is identical); videos are copied as they are when they are already small, and only re-encoded
 * when they are heavy. `crf` is x264's constant quality: lower is better and bigger.
 */
export interface OfflineQualitySpec {
  label: string;
  blurb: string;
  imageMaxEdge: number;
  avifQuality: number;
  ssimFloor: number;
  videoShortEdge: number;
  crf: number;
  maxKbps: number;
  audioKbps: number;
  /** A video at or under this bitrate is already small, so it is copied as it is instead of re-encoded. */
  efficientKbpsHd: number;
  efficientKbpsSd: number;
}

export const OFFLINE_QUALITY_SPECS: Record<OfflineQuality, OfflineQualitySpec> = {
  high: {
    label: "Very high",
    blurb: "Looks the same as the original on a phone. Photos up to 3072 px, videos up to 1080p.",
    imageMaxEdge: 3072,
    avifQuality: 63,
    ssimFloor: 0.95,
    videoShortEdge: 1080,
    crf: 23,
    maxKbps: 8000,
    audioKbps: 128,
    efficientKbpsHd: 6500,
    efficientKbpsSd: 4000,
  },
  balanced: {
    label: "Balanced",
    blurb: "Saves more space. Photos up to 2560 px, videos up to 1080p.",
    imageMaxEdge: 2560,
    avifQuality: 56,
    ssimFloor: 0.94,
    videoShortEdge: 1080,
    crf: 25,
    maxKbps: 5000,
    audioKbps: 112,
    efficientKbpsHd: 5000,
    efficientKbpsSd: 3000,
  },
  compact: {
    label: "Compact",
    blurb: "Smallest files. Photos up to 1920 px, videos up to 720p.",
    imageMaxEdge: 1920,
    avifQuality: 48,
    ssimFloor: 0.92,
    videoShortEdge: 720,
    crf: 27,
    maxKbps: 2500,
    audioKbps: 96,
    efficientKbpsHd: 2800,
    efficientKbpsSd: 1800,
  },
};

/**
 * Schema for `.gather/offline.json`. A file written by the first version (with `image`, `video` and
 * `prepareInBackground` keys) still loads: those keys are ignored and `quality` takes its default.
 */
export const offlineSettingsSchema = z.object({
  version: z.literal(2).default(2),
  enabled: z.boolean().default(false),
  accounts: offlineAccountListSchema.default("all"),
  includeImages: z.boolean().default(true),
  includeVideos: z.boolean().default(true),
  selection: offlineSelectionSchema.default("all"),
  newestCount: z.number().int().min(1, "Use at least 1 file.").max(10000, "Use 10,000 or fewer.").default(200),
  quality: offlineQualitySchema.default("high"),
  phoneBudgetMB: z.number().int().min(500, "Use at least 500 MB.").max(50000, "Use 50,000 MB or less.").default(2000),
  pcCacheMB: z.number().int().min(256, "Use at least 256 MB.").max(100000, "Use 100,000 MB or less.").default(10000),
  onlyWhenPluggedIn: z.boolean().default(true),
  /** Where the prepared copies live; empty is the default folder inside the app data folder. Not in the patch schema: a phone must never set a path. */
  cacheDir: z.string().trim().max(500).default(""),
});

export const offlineSettingsPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    accounts: offlineAccountListSchema.optional(),
    includeImages: z.boolean().optional(),
    includeVideos: z.boolean().optional(),
    selection: offlineSelectionSchema.optional(),
    newestCount: z.number().int().min(1, "Use at least 1 file.").max(10000, "Use 10,000 or fewer.").optional(),
    quality: offlineQualitySchema.optional(),
    phoneBudgetMB: z.number().int().min(500, "Use at least 500 MB.").max(50000, "Use 50,000 MB or less.").optional(),
    pcCacheMB: z.number().int().min(256, "Use at least 256 MB.").max(100000, "Use 100,000 MB or less.").optional(),
    onlyWhenPluggedIn: z.boolean().optional(),
  })
  .strict();

export type OfflineSelection = z.infer<typeof offlineSelectionSchema>;
export type OfflineSettings = z.infer<typeof offlineSettingsSchema>;
export type OfflineSettingsPatch = z.infer<typeof offlineSettingsPatchSchema>;

export const DEFAULT_OFFLINE_SETTINGS: OfflineSettings = {
  version: 2,
  enabled: false,
  accounts: "all",
  includeImages: true,
  includeVideos: true,
  selection: "all",
  newestCount: 200,
  quality: "high",
  phoneBudgetMB: 2000,
  pcCacheMB: 10000,
  onlyWhenPluggedIn: true,
  cacheDir: "",
};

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

export type OfflineCopyState = "ready" | "pending" | "failed";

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
}

export interface OfflinePlanTotals {
  planned: number;
  ready: number;
  pending: number;
  failed: number;
  readyBytes: number;
  pendingBytes: number;
}

export type OfflinePause = "download" | "battery";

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
}

export function isAccountIncluded(settings: Pick<OfflineSettings, "accounts">, folder: string): boolean {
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
  const byName = b.filename.localeCompare(a.filename, undefined, { numeric: true });
  if (byName !== 0) return byName;
  if (b.mtime !== a.mtime) return b.mtime - a.mtime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A video this many pixels over the quality's short edge (1088 for 1080p, from macroblock rounding) is not worth re-encoding. */
export const OFFLINE_SIZE_TOLERANCE = 8;

const TINY_IMAGE_BYTES = 48 * 1024;
const MIN_IMAGE_BYTES = 6 * 1024;

/**
 * A guess at a copy's size before it is made, so the plan and the Settings summary have something to add up.
 * The real size replaces it as soon as the PC has made the copy.
 */
export function estimateOfflineBytes(
  file: Pick<OfflineIndexFile, "kind" | "size" | "width" | "height" | "duration">,
  quality: OfflineQuality,
): number {
  if (file.size <= 0) return 0;
  const spec = OFFLINE_QUALITY_SPECS[quality];
  if (file.kind === "image") {
    if (file.size <= TINY_IMAGE_BYTES) return file.size;
    let scale = 1;
    if (file.width && file.height) {
      const longest = Math.max(file.width, file.height);
      if (longest > spec.imageMaxEdge) scale = (spec.imageMaxEdge / longest) ** 2;
    }
    return Math.max(MIN_IMAGE_BYTES, Math.min(file.size, Math.round(file.size * scale * 0.45)));
  }
  if (!file.duration || file.duration <= 0) return Math.min(file.size, Math.round(file.size * 0.5));
  const sourceKbps = (file.size * 8) / 1000 / file.duration;
  const shortEdge = file.width && file.height ? Math.min(file.width, file.height) : 720;
  const efficient = shortEdge > 720 ? spec.efficientKbpsHd : spec.efficientKbpsSd;
  if (shortEdge <= spec.videoShortEdge + OFFLINE_SIZE_TOLERANCE && sourceKbps <= efficient) return file.size;
  const target = Math.min(spec.maxKbps * 0.6, sourceKbps * 0.35);
  return Math.max(1, Math.min(file.size, Math.round(((target + spec.audioKbps) * 125) * file.duration)));
}

/** Request URL, and Cache Storage key, for a file's 320 px thumbnail. */
export function offlineThumbUrl(account: string, folder: string, filename: string, version: string): string {
  const params = new URLSearchParams({
    account,
    path: offlineRelPath(folder, filename),
    v: version,
  });
  return `/m/api/offline/thumb?${params.toString()}`;
}

/** Request URL, and Cache Storage key, for a file's offline copy. The service worker builds the same string. */
export function offlineFileUrl(account: string, folder: string, filename: string, version: string): string {
  const params = new URLSearchParams({
    account,
    path: offlineRelPath(folder, filename),
    v: version,
  });
  return `/m/api/offline/file?${params.toString()}`;
}
