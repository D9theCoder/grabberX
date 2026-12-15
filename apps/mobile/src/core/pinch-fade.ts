/**
 * The lighter way a pinch changes a grid: nothing moves with the fingers, and once they have spread or closed far
 * enough the grid fades out and comes back with one step more or fewer across (`PinchMode` "fade").
 */

/** How far apart the fingers go, as a ratio of where they were, before the grid changes. */
export const FADE_THRESHOLD = 1.3;

/**
 * Which way along the column choices a pinch has gone since `from`, its scale when the last step was taken: -1 for
 * fewer across (spread), 1 for more (closed), 0 for not far enough yet.
 */
export function fadeStep(scale: number, from: number): -1 | 0 | 1 {
  "worklet";
  if (!(from > 0) || !(scale > 0)) return 0;
  const ratio = scale / from;
  if (ratio >= FADE_THRESHOLD) return -1;
  if (ratio <= 1 / FADE_THRESHOLD) return 1;
  return 0;
}
