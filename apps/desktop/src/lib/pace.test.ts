import { describe, expect, it } from "vitest";
import { freeAt, limitedBy, MAX_BUDGET, MIN_BUDGET, newBucket, rolled, spent, START_BUDGET, WINDOW_MS } from "@/lib/request-budget";
import { siteKey } from "@grabberx/shared/lib/request-site";
import { interestOf, isDue, isStoryDue, MAX_PACE_MS, MAX_SCALE, MIN_PACE_MS, MIN_SCALE, opened, paceOf, postingRate, scaleFor } from "@/lib/update-pace";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-16T12:00:00Z");

describe("request budget", () => {
  it("waits for the next window once the budget is spent, and starts over when the clock was set back", () => {
    const full = spent(newBucket(NOW), START_BUDGET, NOW);
    expect(freeAt(full, true, NOW)).toBe(NOW + WINDOW_MS);
    expect(freeAt(full, false, NOW)).toBe(0);
    expect(freeAt(full, true, NOW + WINDOW_MS)).toBe(0);

    expect(freeAt(spent(newBucket(NOW), START_BUDGET, NOW), true, NOW - DAY)).toBe(0);

    expect(siteKey({ site: "x", account: "a" })).toBe("x");
    expect(siteKey({ site: "url", account: "https://x.com/a/likes" })).toBe("x");
    expect(siteKey({ site: "url", account: "https://fapello.com/a/" })).toBe("fapello.com");
  });

  it("drops once per window when the site says no, and earns more only from a window it used up without one", () => {
    const once = limitedBy(newBucket(NOW), 600, NOW);
    expect(once).toMatchObject({ budget: 70, cooldownUntil: NOW + 600_000 });
    expect(limitedBy(once, 300, NOW + 1000)).toMatchObject({ budget: 70, cooldownUntil: NOW + 600_000 });
    expect(freeAt(once, true, NOW)).toBe(NOW + 600_000);
    // A cooldown outlives the window it began in.
    expect(freeAt(limitedBy(newBucket(NOW), 3600, NOW), true, NOW + WINDOW_MS)).toBe(NOW + 3600_000);
    let low = newBucket(NOW);
    for (let i = 0; i < 20; i++) low = limitedBy(low, 1, NOW + i * WINDOW_MS);
    expect(low.budget).toBe(MIN_BUDGET);

    expect(rolled(spent(newBucket(NOW), START_BUDGET, NOW), NOW + WINDOW_MS).budget).toBe(105);
    expect(rolled(spent(newBucket(NOW), 5, NOW), NOW + WINDOW_MS).budget).toBe(START_BUDGET);
    expect(rolled(limitedBy(spent(newBucket(NOW), 200, NOW), 1, NOW), NOW + WINDOW_MS).budget).toBe(70);
    expect(rolled({ ...newBucket(NOW), budget: MAX_BUDGET, used: MAX_BUDGET }, NOW + WINDOW_MS).budget).toBe(MAX_BUDGET);
  });
});

describe("update pace", () => {
  const every = (gap: number, count = 60, newest = NOW) => Array.from({ length: count }, (_, i) => newest - i * gap);

  it("counts sittings, not posts, gains interest from different days, and loses it again", () => {
    expect(postingRate(every(DAY), NOW)).toBeCloseTo(1, 1);
    expect(postingRate(every(6 * HOUR), NOW)).toBeCloseTo(4, 0);
    // Ten photos within minutes, once a week: the same as one post a week.
    const bursts = every(7 * DAY, 10).flatMap((time) => every(5 * 60_000, 10, time));
    expect(postingRate(bursts, NOW)!).toBeCloseTo(postingRate(every(7 * DAY, 10), NOW)!, 1);
    expect(postingRate([NOW, NOW - DAY], NOW)).toBeUndefined();

    let opens = opened(undefined, NOW);
    expect(opened(opens, NOW + 60_000)).toBe(opens);
    const once = interestOf(opens, NOW);
    for (let day = 1; day < 12; day++) opens = opened(opens, NOW + day * DAY);
    const then = NOW + 11 * DAY;
    expect(interestOf(undefined, NOW)).toBe(1);
    expect(once).toBeGreaterThan(1);
    expect(interestOf(opens, then)).toBe(9);
    expect(interestOf(opens, then + 90 * DAY)).toBeLessThan(1.5);
  });

  it("waits by the square root of how much an account is wanted, stretched until a big library fits", () => {
    expect(paceOf(4 * 9, 1)).toBe(8 * HOUR);
    expect(paceOf(4, 1)).toBe(DAY);
    expect(paceOf(1 / 30, 1) / DAY).toBeCloseTo(11, 0);
    expect(paceOf(1000, 1)).toBe(MIN_PACE_MS);
    expect(paceOf(0.001, 1)).toBe(MAX_PACE_MS);
    // Yesterday's pass ended a few minutes after it began.
    expect(isDue(NOW - DAY + 10 * 60_000, 4, 1, NOW)).toBe(true);
    expect(isDue(NOW - DAY / 2, 4, 1, NOW)).toBe(false);
    expect(isDue(undefined, 0.01, 4, NOW)).toBe(true);

    const library = (size: number) => Array.from({ length: size }, () => ({ wanted: 1, cost: 1, daily: false }));
    expect(scaleFor(library(5), 33)).toBe(MIN_SCALE);
    const scale = scaleFor(library(100), 33);
    expect((100 * DAY) / paceOf(1, scale)).toBeLessThanOrEqual(33.01);
    expect(scaleFor(library(5000), 33)).toBe(MAX_SCALE);
    // Daily looks at stories are part of the day's requests, so the others wait longer.
    const storied = Array.from({ length: 12 }, () => ({ wanted: 0.01, cost: 2, daily: true }));
    expect(scaleFor([...library(100), ...storied], 60)).toBeGreaterThan(scaleFor(library(100), 60));
  });

  it("reads stories before one can be gone, and leaves a site that refused them alone for a while", () => {
    const evening = NOW - 8 * HOUR;
    // The nightly pass: the next one comes after a day, too late for a story from right after the evening's look.
    expect(isStoryDue({ storiesAt: evening, storiesTriedAt: evening }, NOW + DAY, NOW)).toBe(true);
    // Every two hours: a later pass is still in time.
    expect(isStoryDue({ storiesAt: evening, storiesTriedAt: evening }, NOW + 2 * HOUR, NOW)).toBe(false);
    expect(isStoryDue({ storiesAt: evening, storiesTriedAt: evening }, NOW + 14 * HOUR, NOW)).toBe(true);
    expect(isStoryDue({}, NOW + HOUR, NOW)).toBe(true);
    expect(isStoryDue({ storiesTriedAt: NOW - HOUR }, NOW + HOUR, NOW)).toBe(false);
    expect(isStoryDue({ storiesTriedAt: NOW - 6 * HOUR }, NOW + HOUR, NOW)).toBe(true);
  });
});
