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
