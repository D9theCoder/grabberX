import { z } from "zod";
import { formatBytes } from "./format";
import { ENGINE_LABELS, lsfgQuality, PRESET_LABELS } from "./interpolation";
import type { InterpolationSettings } from "./interpolation";
import { LSFG_LABELS } from "./lsfg";
import type { LsfgVersion } from "./lsfg";

/** Smoothed videos kept on the PC, so they play at once the next time. */
export const smoothCacheSchema = z.object({
  /** A video plays without a saved file, so saving one to cache is a choice. */
  keep: z.boolean().catch(true).default(true),
  /** Whether a video closed or seeked part way is finished in the background after playback stops. */
  finishInBackground: z.boolean().catch(true).default(true),
  /** Whether videos made to match a playback speed other than 1× are saved too. */
  keepSpeeds: z.boolean().catch(false).default(false),
  limitGB: z.number().min(0.1).max(1000).catch(1).default(1),
  /** Days since a video was last watched before its copy goes. 0 keeps it until the space is needed. */
  days: z.number().int().min(0).max(3650).catch(7).default(7),
});

export type SmoothCacheSettings = z.infer<typeof smoothCacheSchema>;

export const GB = 1024 ** 3;

/** Names one smoothed video, saved or being made. */
export const SMOOTH_ID = /^[0-9a-f]{40}-\d{1,9}$/;

export interface SmoothItem {
  id: string;
  account: string;
  path: string;
  /** The version of the original, for its thumbnail's address. */
  version: string;
  /** The engine and rate it was made with, such as "open-svpflow Balanced, 165 fps". */
  madeWith: string;
  state: "waiting" | "processing" | "failed" | "saved";
  /** 0 to 1 while processing. */
  progress: number;
  /** Seconds left, once there is enough to go on. */
  left: number | null;
  /** What it is doing, or why it failed. */
  note: string | null;
  bytes: number | null;
  addedAt: number;
}

/** Settings lists this many; the rest are on a page of their own. */
export const SMOOTH_LISTED = 3;

export function smoothStateText(item: SmoothItem): string {
  if (item.state === "saved") return `Saved, ${formatBytes(item.bytes ?? 0)}`;
  if (item.state === "failed") return item.note ?? "Couldn't process this video.";
  if (item.state === "waiting") return "Waiting to be processed";
  if (item.note) return item.note;
  return [`Processing, ${Math.floor(item.progress * 100)}%`, formatLeft(item.left)].filter(Boolean).join(", ");
}

/** What taking a row off the list is called: work is stopped or removed, a saved copy deleted. */
export function smoothRemoveLabel(state: SmoothItem["state"]): "Stop" | "Remove" | "Delete" {
  if (state === "processing") return "Stop";
  return state === "saved" ? "Delete" : "Remove";
}

export interface SmoothLibrary {
  items: SmoothItem[];
  usedBytes: number;
  limitBytes: number;
}

/** Whether this PC can run LSFG: the app's program for it, the user's own Lossless.dll, and the versions in that. */
export interface LsfgStatus {
  built: boolean;
  dll: string | null;
  versions: LsfgVersion[];
}

export function madeWith(settings: InterpolationSettings, fps: number): string {
  const { engine, lsfgVersion, rifeDetail } = settings;
  let how: string;
  if (engine === "lsfg") {
    const { performance, flowScale } = lsfgQuality(settings);
    how = `${LSFG_LABELS[lsfgVersion]} ${performance ? "performance " : ""}${Math.round(flowScale * 100)}%`;
  } else if (engine === "rife4") how = ENGINE_LABELS.rife4 + (rifeDetail === null ? "" : ` ${rifeDetail}p`);
  else how = `${ENGINE_LABELS[engine]} ${PRESET_LABELS[settings.preset]}`;
  return `${how}, ${Math.round(fps * 100) / 100} fps`;
}

/** The name a saved copy is downloaded under, plain enough for any file system and HTTP header. */
export function downloadName(path: string, made: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}_${made}`.replace(/[^\w.()-]+/g, "-") + ".mp4";
}

/** "about 2 min left"; empty until there is something to say. */
export function formatLeft(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "";
  if (seconds < 60) return "less than a minute left";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min left`;
  return `about ${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}
