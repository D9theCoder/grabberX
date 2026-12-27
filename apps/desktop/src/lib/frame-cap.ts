/** Whether glass keeps to about 60 frames a second. Off, it moves at the screen's own rate (Settings → Glass). */
export const FRAME_CAP = { on: false };

const FRAME_MS = 1000 / 60;
/** What a screen's clock may be off by and still count as an even part of that. */
const SLACK_MS = 0.6;

/**
 * Says for each refresh of the screen whether an animation loop should let it pass. Glass is drawn on every n-th refresh,
 * with the largest n that still makes 60 a second. A plain "at least 16 ms apart" drew 48 frames a second on a 144 Hz
 * screen and 37 on a 75 Hz one, as it had to wait for the refresh after. Each loop needs a cap of its own.
 */
export function createFrameCap(): (now: number, last: number) => boolean {
  let seen = 0;
  return (now, last) => {
    const refresh = now - seen;
    seen = now;
    return FRAME_CAP.on && last > 0 && now - last + refresh <= FRAME_MS + SLACK_MS;
  };
}
