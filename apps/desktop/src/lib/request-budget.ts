/**
 * How many requests a site is asked in one window, learned from when it says no. Pure: the clock is passed in.
 * gallery-dl does not report its requests, so `used` is an estimate; the budget learns in the same unit, which is
 * what makes the estimate good enough.
 */

/** X counts its requests over 15 minutes. */
export const WINDOW_MS = 15 * 60_000;
export const START_BUDGET = 100;
export const MIN_BUDGET = 10;
export const MAX_BUDGET = 500;
/** When a site limits requests without saying for how long. */
export const DEFAULT_COOLDOWN_S = WINDOW_MS / 1000;

export interface Bucket {
  budget: number;
  windowStart: number;
  used: number;
  /** The site said no in this window, so the window lowered the budget already. */
  limited: boolean;
  cooldownUntil: number;
}

export const newBucket = (now: number): Bucket => ({ budget: START_BUDGET, windowStart: now, used: 0, limited: false, cooldownUntil: 0 });

/** The bucket as it is at `now`: a window that passed starts a new one, and one spent in full without a no earns a little more. */
export function rolled(bucket: Bucket, now: number): Bucket {
  const age = now - bucket.windowStart;
  // A clock set back would otherwise hold the window open until it caught up.
  if (age >= 0 && age < WINDOW_MS) return bucket;
  const earned = !bucket.limited && bucket.used >= bucket.budget;
  const budget = earned ? Math.min(MAX_BUDGET, bucket.budget + Math.max(2, Math.round(bucket.budget * 0.05))) : bucket.budget;
  const cooldownUntil = Math.min(bucket.cooldownUntil, now + 24 * 60 * 60_000);
  return { budget, windowStart: now, used: 0, limited: false, cooldownUntil };
}

export function spent(bucket: Bucket, requests: number, now: number): Bucket {
  const current = rolled(bucket, now);
  return { ...current, used: current.used + requests };
}

/** The site said no. The budget drops once per window, however many downloads heard it. */
export function limitedBy(bucket: Bucket, seconds: number, now: number): Bucket {
  const current = rolled(bucket, now);
  return {
    ...current,
    budget: current.limited ? current.budget : Math.max(MIN_BUDGET, Math.floor(current.budget * 0.7)),
    limited: true,
    cooldownUntil: Math.max(current.cooldownUntil, now + seconds * 1000),
  };
}

/** When the site may be asked again; `now` or earlier means it may be asked now. */
export function freeAt(bucket: Bucket, counted: boolean, now: number): number {
  const current = rolled(bucket, now);
  const windowEnd = counted && current.used >= current.budget ? current.windowStart + WINDOW_MS : 0;
  return Math.max(current.cooldownUntil, windowEnd);
}
