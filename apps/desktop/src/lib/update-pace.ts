/** How often an account is worth asking, from how often it posts. Pure. */

const HOUR_MS = 60 * 60_000;
export const MIN_PACE_MS = 6 * HOUR_MS;
export const MAX_PACE_MS = 14 * 24 * HOUR_MS;
/** A pass at the same time each day finds an account a few minutes short of a day old; that still counts as a day. */
const SLACK = 0.9;

/**
 * Half the usual gap between posts, or longer once the account has been silent for a while. `postTimes` are its
 * newest posts, newest first. Undefined when there are too few to tell.
 */
export function paceOf(postTimes: readonly number[], now: number): number | undefined {
  if (postTimes.length < 3) return undefined;
  const gaps = postTimes.slice(1).map((time, index) => postTimes[index]! - time).sort((a, b) => a - b);
  const usual = gaps[Math.floor(gaps.length / 2)]!;
  const silence = now - postTimes[0]!;
  return Math.min(MAX_PACE_MS, Math.max(MIN_PACE_MS, usual / 2, silence / 10));
}

/** How overdue an account is: 1 or more is due, and the largest goes first. Never looked at, or no pace, is always due. */
export function overdue(lastCheckedAt: number | undefined, pace: number | undefined, now: number): number {
  if (lastCheckedAt === undefined) return Number.POSITIVE_INFINITY;
  const since = Math.max(0, now - lastCheckedAt);
  return pace === undefined ? 1 + since / MAX_PACE_MS : since / (pace * SLACK);
}
