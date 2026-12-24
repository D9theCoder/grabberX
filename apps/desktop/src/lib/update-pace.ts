/** Who is worth asking first, and how soon again: from how often an account posts and how often it is opened. Pure. */

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
export const MIN_PACE_MS = 6 * HOUR_MS;
export const MAX_PACE_MS = 14 * DAY_MS;
/** Between two checks of an account that posts once a day and is never opened, at scale 1. */
const BASE_DAYS = 2;
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;
/** A day has 96 windows. Scheduled updates plan with this many, and leave the rest for the user. */
export const WINDOWS_PER_DAY = 4;
/** A pass at the same time each day finds an account a few minutes short of a day old; that still counts as a day. */
const SLACK = 0.9;

/** Posts this close together are one sitting: ten photos in an evening are one reason to look, not ten. */
const SITTING_MS = HOUR_MS;
/** A sitting this long ago counts about a third of one today, so a silent account slows down by itself. */
const MEMORY_DAYS = 30;
/** An account that stopped posting still comes up now and then. */
const LEAST_RATE = 1 / 90;

/** Opening an account counts half after this long. */
const OPEN_HALF_LIFE_DAYS = 14;
/** About nine days of opening an account daily. */
const FULL_INTEREST_OPENS = 7;
const MOST_INTEREST = 9;

/** How often an account was opened: a count that fades, as it was at `at`. */
export interface Opens {
  count: number;
  at: number;
}

const days = (ms: number) => Math.max(0, ms) / DAY_MS;

/** Sittings per day. `postTimes` are the newest posts, newest first. Undefined when there are too few to tell. */
export function postingRate(postTimes: readonly number[], now: number): number | undefined {
  // Posts from later than now mean the clock is behind, and their span would be nothing: a rate without end.
  const times = postTimes.filter((time) => time < now);
  if (times.length < 3) return undefined;
  const sittings = times.filter((time, index) => index === 0 || times[index - 1]! - time > SITTING_MS);
  // The oldest one only says how far back the others reach.
  const counted = sittings.length > 1 ? sittings.slice(0, -1) : sittings;
  const span = sittings.length > 1 ? days(now - sittings.at(-1)!) : Infinity;
  const sum = counted.reduce((total, time) => total + Math.exp(-days(now - time) / MEMORY_DAYS), 0);
  return Math.max(LEAST_RATE, sum / (MEMORY_DAYS * (1 - Math.exp(-span / MEMORY_DAYS))));
}

function openCount(opens: Opens | undefined, now: number): number {
  return opens ? opens.count * 2 ** (-days(now - opens.at) / OPEN_HALF_LIFE_DAYS) : 0;
}

/** Counts an opening, once per day however often the page is opened. */
export function opened(opens: Opens | undefined, now: number): Opens {
  if (opens && new Date(opens.at).toDateString() === new Date(now).toDateString()) return opens;
  return { count: openCount(opens, now) + 1, at: now };
}

/** 1 for an account that is never opened, 9 for one that is opened daily. */
export function interestOf(opens: Opens | undefined, now: number): number {
  return 1 + (MOST_INTEREST - 1) * Math.min(1, openCount(opens, now) / FULL_INTEREST_OPENS);
}

/** A check from later than now was noted while the clock was ahead, and says nothing about when. */
const isKnown = (lastCheckedAt: number | undefined, now: number): lastCheckedAt is number => lastCheckedAt !== undefined && lastCheckedAt <= now;

/**
 * About how many posts are missing by now, times how long they have been missing, times how much they are wanted. For
 * a fixed number of requests, asking the highest first keeps the sum of all accounts lowest. The time is squared, so
 * every account gets to the front, and one that posts a hundred times as much is asked ten times as often.
 */
export function scoreOf(lastCheckedAt: number | undefined, wanted: number, now: number): number {
  return !isKnown(lastCheckedAt, now) ? Infinity : wanted * days(now - lastCheckedAt) ** 2;
}

/** How long an account is left alone after a check. `wanted` is its posting rate times its interest. */
export function paceOf(wanted: number, scale: number): number {
  return Math.min(MAX_PACE_MS, Math.max(MIN_PACE_MS, (BASE_DAYS * scale * DAY_MS) / Math.sqrt(wanted)));
}

export function isDue(lastCheckedAt: number | undefined, wanted: number, scale: number, now: number): boolean {
  return !isKnown(lastCheckedAt, now) || now - lastCheckedAt >= paceOf(wanted, scale) * SLACK;
}

/** When an account's stories were last read, and last asked for: a sign-in that ran out makes the two differ. */
export interface StoryTimes {
  storiesAt?: number;
  storiesTriedAt?: number;
}

/**
 * A story is there for a day, so stories are read now if the next pass would be too late for one that came right after
 * the last look. Where that look failed, the next one waits a little.
 */
export function isStoryDue({ storiesAt, storiesTriedAt }: StoryTimes, nextPassAt: number, now: number): boolean {
  if (isKnown(storiesTriedAt, now) && storiesTriedAt > (storiesAt ?? 0) && now - storiesTriedAt < MIN_PACE_MS * SLACK) return false;
  return !isKnown(storiesAt, now) || nextPassAt - storiesAt >= DAY_MS * SLACK;
}

/** Asked about within the last day, as far as a day's requests go. */
export const isToday = (askedAt: number | undefined, now: number): boolean => isKnown(askedAt, now) && now - askedAt < DAY_MS * SLACK;

/** An account a pass plans for. */
export interface Planned {
  wanted: number;
  /** What one check of it takes, next to one of the posts alone. */
  cost: number;
  /** Its stories are wanted, so it is asked at least once a day. */
  daily: boolean;
}

/** Stretches every pace by as much as it takes for these accounts to need no more than `perDay` checks a day. */
export function scaleFor(accounts: readonly Planned[], perDay: number): number {
  const needs = (scale: number) => accounts.reduce((sum, { wanted, cost, daily }) => sum + cost * Math.max(daily ? 1 : 0, DAY_MS / paceOf(wanted, scale)), 0);
  let [low, high] = [MIN_SCALE, MAX_SCALE];
  if (needs(low) <= perDay) return low;
  for (let step = 0; step < 20; step += 1) {
    const middle = (low + high) / 2;
    if (needs(middle) > perDay) low = middle;
    else high = middle;
  }
  return high;
}
