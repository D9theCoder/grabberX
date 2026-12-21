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
  /** False from a PC that makes no offline copies by itself, as none does since ADR-40. */
  enabled: boolean;
  version: string;
  generatedAt: string;
  incremental: boolean;
  accounts: OfflineIndexAccount[];
  files: OfflineIndexFile[];
  removed?: string[];
  totalFiles: number;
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

/** A guess at a copy's size before it is made, for the choice of a quality. */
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

/** The request URL of a file's 320 px thumbnail. */
export function offlineThumbUrl(account: string, folder: string, filename: string, version: string): string {
  return `/m/api/offline/thumb?${new URLSearchParams({ account, path: offlineRelPath(folder, filename), v: version })}`;
}

/** What `keptCopyUrl` answers with besides its status. A PC from before that address sends none. */
export const KEPT_COPY_HEADER = "x-grabberx-copy";
export const KEPT_COPY_STATES = ["ready", "preparing", "refused", "changed", "missing"] as const;
export type KeptCopyState = (typeof KEPT_COPY_STATES)[number];

/** One file in a quality the phone's owner picked for it to keep. */
export function keptCopyUrl(file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">, quality: OfflineQuality): string {
  return `/m/api/media/copy?${new URLSearchParams({ account: file.account, path: offlineRelPath(file.folder, file.filename), v: file.v, quality })}`;
}
