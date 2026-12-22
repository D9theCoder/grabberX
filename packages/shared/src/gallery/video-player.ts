/** Playback speeds of the stepped slider, slowest to fastest. */
export const PLAYBACK_SPEEDS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3] as const;
/** The speeds a press away, beside the slider. */
export const SPEED_PRESETS = [0.5, 1, 1.5, 2] as const;
export const DEFAULT_SPEED = 1;
export const SKIP_SECONDS = 5;

export function speedIndex(rate: number): number {
  if (!Number.isFinite(rate)) return PLAYBACK_SPEEDS.indexOf(DEFAULT_SPEED);
  const off = PLAYBACK_SPEEDS.map((speed) => Math.abs(speed - rate));
  return off.indexOf(Math.min(...off));
}

export function formatSpeed(rate: number): string {
  return `${rate}×`;
}

/** Where a skip lands: never before the start, never past the end (when the length is known). */
export function skipTarget(current: number, duration: number, delta: number): number {
  const target = Math.max(0, (Number.isFinite(current) ? current : 0) + delta);
  return Number.isFinite(duration) && duration > 0 ? Math.min(duration, target) : target;
}

/** A double tap on the left third skips back, on the right third skips forward; the middle keeps the zoom toggle. */
export function tapRegion(clientX: number, left: number, width: number): "back" | "forward" | "middle" {
  if (!(width > 0)) return "middle";
  const ratio = (clientX - left) / width;
  if (ratio < 1 / 3) return "back";
  return ratio > 2 / 3 ? "forward" : "middle";
}

/**
 * What the player remembers between visits. Speed is not here on purpose: a viewer that reopened at 0.1x
 * would look broken, so each viewer starts at normal speed.
 */
export interface VideoPrefs {
  autoplay: boolean;
  volume: number;
  muted: boolean;
  /** Extra frames are made while the video plays. */
  smooth: boolean;
}

export const DEFAULT_PREFS: VideoPrefs = { autoplay: false, volume: 1, muted: false, smooth: false };

/** Reads what the player stored; anything missing or malformed falls back to the default, so a bad value never breaks playback. */
export function parsePrefs(raw: string | null): VideoPrefs {
  if (raw === null) return DEFAULT_PREFS;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return DEFAULT_PREFS;
  }
  if (typeof data !== "object" || data === null) return DEFAULT_PREFS;
  const { autoplay, volume, muted, smooth } = data as Record<string, unknown>;
  const loudness = typeof volume === "number" && Number.isFinite(volume) ? volume : DEFAULT_PREFS.volume;
  return {
    autoplay: autoplay === true,
    volume: Math.min(1, Math.max(0, loudness)),
    muted: muted === true,
    smooth: smooth === true,
  };
}
