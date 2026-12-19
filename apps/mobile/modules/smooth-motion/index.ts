import { requireOptionalNativeModule } from "expo";
import type { VideoPlayer } from "expo-video";

export interface SmoothOptions {
  superOpt: string;
  analyseOpt: string;
  smoothOpt: string;
  halfSearch: boolean;
  /** The shorter side a video is scaled down to before smoothing; 0 keeps its own size. */
  maxShort: number;
  /** Frames a second to reach; 0 doubles the video's own. */
  target: number;
  /** Playback speed the rate in `smoothOpt` was chosen for; 1 when speed matching is off. */
  speed: number;
  /** The most frames a second of video to make, which only slow motion reaches. */
  maxFps: number;
  /** Absent means open-svpflow. LSFG reads the fields below and `maxShort`, `target`, `speed` and `maxFps`. */
  engine?: "svpflow" | "lsfg";
  /** The file of the user's own LSFG shaders, as the PC translated them. */
  lsfgShaders?: string;
  lsfgFlowScale?: number;
  lsfgPerformance?: boolean;
}

interface Native {
  screenFps(): number;
  attach(player: VideoPlayer, options: SmoothOptions): void;
  setActive(player: VideoPlayer, active: boolean): void;
  /** Absent in a build from before the phone kept the PC's smooth copies. */
  copyUri?(url: string, headers: Record<string, string>, key: string): string | null;
  copyLimit?(): number;
  setCopyLimit?(bytes: number): Promise<void>;
  copyBytes?(): Promise<number>;
  clearCopies?(): Promise<void>;
  warmCopy?(url: string, headers: Record<string, string>, key: string): Promise<boolean>;
}

// Absent anywhere but in the Android build.
const native = requireOptionalNativeModule<Native>("GrabberxSmooth");

export const canSmooth = native !== null;

/** The fastest the screen can refresh. */
export function screenFps(): number {
  return native?.screenFps() ?? 60;
}

/** Turns smooth motion on for a player that hasn't been given a video yet. */
export function attachSmooth(player: VideoPlayer, options: SmoothOptions): void {
  native?.attach(player, options);
}

/** Only the visible player should open an engine and compute frames; preloaded neighbours stay passthrough. */
export function setSmoothActive(player: VideoPlayer, active: boolean): void {
  native?.setActive(player, active);
}

/** Whether this build keeps the PC's saved smooth copies on the phone as they play. */
export const keepsCopies = typeof native?.copyUri === "function";

/**
 * Where the player reads one of the PC's saved smooth copies so it is kept on the phone, apart from the originals'
 * video cache, and fetched well ahead of the picture. Null when this build can't, and the PC's address plays as before.
 */
export function copyUri(url: string, headers: Record<string, string>, key: string): string | null {
  return keepsCopies ? native!.copyUri!(url, headers, key) : null;
}

/** The most the PC's copies may take on this phone, in bytes. */
export function copyLimit(): number | null {
  return native?.copyLimit ? native.copyLimit() : null;
}

export async function setCopyLimit(bytes: number): Promise<void> {
  await native?.setCopyLimit?.(bytes);
}

/** What the PC's copies take on this phone now, in bytes. */
export async function copyBytes(): Promise<number | null> {
  return native?.copyBytes ? native.copyBytes() : null;
}

export async function clearCopies(): Promise<void> {
  await native?.clearCopies?.();
}

/** Fetches the start of a copy that may be opened next, so it starts as soon as it is. */
export async function warmCopy(url: string, headers: Record<string, string>, key: string): Promise<void> {
  await native?.warmCopy?.(url, headers, key).catch(() => false);
}
