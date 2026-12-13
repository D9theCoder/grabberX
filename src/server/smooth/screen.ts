/** More frames than this can't be made while the video plays. */
const MAX_SCREEN_FPS = 240;

/** The refresh rate of the viewer's screen, as the page reports it. */
export function screenRateOf(value: unknown): number | undefined {
  const rate = Math.round(Number(value));
  return rate >= 24 ? Math.min(rate, MAX_SCREEN_FPS) : undefined;
}

/** The playback speed a request asks frames for, within what the player offers. */
export function speedOf(value: string | null): number {
  const speed = Number(value ?? 1);
  return Number.isFinite(speed) && speed > 0 ? Math.min(3, Math.max(0.1, speed)) : 1;
}
