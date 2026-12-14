import { z } from "zod";
import { formatBytes } from "@/lib/format";
import { ENGINE_LABELS, lsfgQuality, PRESET_LABELS } from "@/lib/interpolation";
import type { InterpolationSettings } from "@/lib/interpolation";

/** Smoothed videos kept on the PC, so they play at once the next time. */

export const smoothCacheSchema = z.object({
  /** open-svpflow plays without a saved file, so keeping one is a choice. RIFE and EMA-VFI videos are always saved. */
  keep: z.boolean().catch(true).default(true),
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
  /** The engine and rate it was made with, such as "RIFE 4.26, 165 fps". */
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

export interface AiStatus {
  state: "unavailable" | "absent" | "installing" | "ready" | "failed";
  /** What is being set up, or why it can't be. */
  note: string | null;
  /** Bytes the engine takes on disk. */
  bytes: number;
  folder: string;
}

/** Whether this PC can run LSFG: the app's program for it, and the user's own Lossless.dll. */
export interface LsfgStatus {
  built: boolean;
  dll: string | null;
}

export function madeWith(settings: InterpolationSettings, fps: number): string {
  const rate = `${Math.round(fps * 100) / 100} fps`;
  if (settings.engine === "rife") return `${ENGINE_LABELS.rife} ${settings.rifeModel}, ${rate}`;
  if (settings.engine === "ema") return `${ENGINE_LABELS.ema} ${settings.emaModel}, ${rate}`;
  if (settings.engine === "lsfg") return `${ENGINE_LABELS.lsfg}${lsfgQuality(settings).performance ? " performance" : ""} ${Math.round(lsfgQuality(settings).flowScale * 100)}%, ${rate}`;
  return `${ENGINE_LABELS.svpflow} ${PRESET_LABELS[settings.preset]}, ${rate}`;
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
