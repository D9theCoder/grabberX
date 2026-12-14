import { z } from "zod";
import { compareNames } from "./post-info";
import type { DetectedLayout, SiteId } from "./spec";
import type { MediaKind } from "./media-types";

export const OFFLINE_THUMB_SIZE = 320;

export const OFFLINE_QUALITIES = ["high", "balanced", "compact"] as const;
export type OfflineQuality = (typeof OFFLINE_QUALITIES)[number];

/**
 * Images are re-encoded only when that saves real space and stays above `ssimFloor` (1 is identical); videos only
 * when heavy: one at or under the `efficientKbps*` bitrate is copied as it is. `crf` is x264's constant quality,
 * lower being better and bigger.
 */
export const OFFLINE_QUALITY_SPECS = {
  high: {
    label: "Very high",
    blurb: "Looks the same as the original on a phone. Photos up to 3072 px, videos up to 1080p.",
    imageMaxEdge: 3072, avifQuality: 63, ssimFloor: 0.95,
    videoShortEdge: 1080, crf: 23, maxKbps: 8000, audioKbps: 128,
    efficientKbpsHd: 6500, efficientKbpsSd: 4000,
  },
  balanced: {
    label: "Balanced",
    blurb: "Saves more space. Photos up to 2560 px, videos up to 1080p.",
    imageMaxEdge: 2560, avifQuality: 56, ssimFloor: 0.94,
    videoShortEdge: 1080, crf: 25, maxKbps: 5000, audioKbps: 112,
    efficientKbpsHd: 5000, efficientKbpsSd: 3000,
  },
  compact: {
    label: "Compact",
    blurb: "Smallest files. Photos up to 1920 px, videos up to 720p.",
    imageMaxEdge: 1920, avifQuality: 48, ssimFloor: 0.92,
    videoShortEdge: 720, crf: 27, maxKbps: 2500, audioKbps: 96,
    efficientKbpsHd: 2800, efficientKbpsSd: 1800,
  },
} satisfies Record<OfflineQuality, unknown>;

export type OfflineQualitySpec = (typeof OFFLINE_QUALITY_SPECS)[OfflineQuality];

const whole = (min: number, max: number, low: string, high: string) => z.number().int().min(min, low).max(max, high);

/** The settings a patch may carry. The patch has no defaults, so it never resets what it doesn't name. */
const fields = {
  enabled: z.boolean(),
  accounts: z.union([
    z.literal("all"),
    z.array(z.string().trim().min(1, "Choose an account.").max(64, "That folder name is too long.")).max(1000),
  ]),
  includeImages: z.boolean(),
  includeVideos: z.boolean(),
  selection: z.enum(["all", "newest"]),
  newestCount: whole(1, 10000, "Use at least 1 file.", "Use 10,000 or fewer."),
  quality: z.enum(OFFLINE_QUALITIES),
  phoneBudgetMB: whole(500, 50000, "Use at least 500 MB.", "Use 50,000 MB or less."),
  pcCacheMB: whole(256, 100000, "Use at least 256 MB.", "Use 100,000 MB or less."),
  onlyWhenPluggedIn: z.boolean(),
  pauseImages: z.boolean(),
  pauseVideos: z.boolean(),
  /** Encode every video on the graphics card, not only long ones: easier on the CPU, larger copies. */
  gpuAllVideos: z.boolean(),
};

/** `.gather/offline.json`. A version 1 file still loads: its own keys are ignored and `quality` takes its default. */
export const offlineSettingsSchema = z.object({
  version: z.literal(2).default(2),
  enabled: fields.enabled.default(false),
  accounts: fields.accounts.default("all"),
  includeImages: fields.includeImages.default(true),
  includeVideos: fields.includeVideos.default(true),
  selection: fields.selection.default("all"),
  newestCount: fields.newestCount.default(200),
  quality: fields.quality.default("high"),
  phoneBudgetMB: fields.phoneBudgetMB.default(2000),
  pcCacheMB: fields.pcCacheMB.default(10000),
  onlyWhenPluggedIn: fields.onlyWhenPluggedIn.default(true),
  pauseImages: fields.pauseImages.default(false),
  pauseVideos: fields.pauseVideos.default(false),
  gpuAllVideos: fields.gpuAllVideos.default(false),
  /** Where the copies live; empty is the folder inside the app data folder. Not patchable: a phone never sets a path. */
  cacheDir: z.string().trim().max(500).default(""),
});

export const offlineSettingsPatchSchema = z.object(fields).partial().strict();
export type OfflineSettings = z.infer<typeof offlineSettingsSchema>;
export type OfflineSettingsPatch = z.infer<typeof offlineSettingsPatchSchema>;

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
