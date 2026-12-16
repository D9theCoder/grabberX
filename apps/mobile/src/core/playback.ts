import { formatDuration } from "@grabberx/shared/lib/post-info";

export const clock = (seconds: number) => formatDuration(seconds) || "0:00";

/** Whether Play starts over. A stream ends on its last frame, a little short of the length. */
export function playedOut(at: number, total: number, stream: boolean): boolean {
  return total > 0 && (at / total >= 0.999 || (stream && at >= total - 0.25));
}

/**
 * How far the video is loaded, as a share of its length. `buffered` is on the player's own clock, which for a stream
 * from the PC starts at `offset`, and is 0 or less while the player can't say.
 */
export function bufferedShare(buffered: number, offset: number, total: number): number {
  return total > 0 && buffered > 0 ? Math.min(1, (offset + buffered) / total) : 0;
}
