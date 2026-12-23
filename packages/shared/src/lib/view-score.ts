/**
 * "Most viewed": how much an album is looked at, weighing how often against how lately. Pure.
 *
 * Each visit adds one to a score that halves every three weeks, so an album opened ten times last month ranks
 * below one opened five times this week, and an album nobody opens any more sinks by itself. Visits close together
 * are one sitting: going in and out of an album while looking through it counts once, not every time.
 */

const DAY_MS = 24 * 60 * 60_000;
/** A visit counts half after this long. */
export const VIEW_HALF_LIFE_DAYS = 21;
/** Visits this close to the one before are the same sitting. */
export const SITTING_MS = 30 * 60_000;

/** An album's score as it was at `at`, the last visit that counted, and `lastAt`, the last visit of all. */
export interface ViewScore {
  score: number;
  at: number;
  lastAt: number;
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The score now: what it was, halved once for every half-life since. */
export function viewScoreAt(views: ViewScore | undefined, now: number): number {
  if (!views) return 0;
  return views.score * 2 ** (-Math.max(0, now - views.at) / DAY_MS / VIEW_HALF_LIFE_DAYS);
}

/** Counts a visit, unless it belongs to the sitting before it. */
export function viewed(views: ViewScore | undefined, now: number): ViewScore {
  if (views && now - views.lastAt < SITTING_MS && now >= views.lastAt) return { ...views, lastAt: now };
  return { score: viewScoreAt(views, now) + 1, at: now, lastAt: now };
}

/** A saved score, or undefined for anything that isn't one. */
export function parseViewScore(value: unknown): ViewScore | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { score, at, lastAt } = value as Record<string, unknown>;
  if (!isTime(score) || !isTime(at) || !isTime(lastAt)) return undefined;
  return { score, at, lastAt };
}

/**
 * Most viewed first. Albums with the same score (above all, those never opened) keep the order `tie` gives them.
 * Scores are compared in whole hundredths, so two albums opened once on the same day don't swap by the minute. Rounded,
 * not by how far apart they are: then A could equal B and B equal C while A and C differ, and a sort has no answer to that.
 */
export function compareViews(a: number, b: number): number {
  return Math.round(b * 100) - Math.round(a * 100);
}
