import { describe, expect, it } from "vitest";
import { freeAt, limitedBy, MAX_BUDGET, MIN_BUDGET, newBucket, rolled, spent, START_BUDGET, WINDOW_MS } from "@/lib/request-budget";
import { siteKey } from "@/lib/request-site";
import { MAX_PACE_MS, MIN_PACE_MS, overdue, paceOf } from "@/lib/update-pace";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-16T12:00:00Z");

describe("request budget", () => {
  it("waits for the next window once the budget is spent, only where requests are counted", () => {
    const full = spent(newBucket(NOW), START_BUDGET, NOW);
    expect(freeAt(full, true, NOW)).toBe(NOW + WINDOW_MS);
    expect(freeAt(full, false, NOW)).toBe(0);
    expect(freeAt(full, true, NOW + WINDOW_MS)).toBe(0);
  });

  it("drops once per window when the site says no, and stays away as long as it asked", () => {
    const once = limitedBy(newBucket(NOW), 600, NOW);
    expect(once).toMatchObject({ budget: 70, cooldownUntil: NOW + 600_000 });
    expect(limitedBy(once, 300, NOW + 1000)).toMatchObject({ budget: 70, cooldownUntil: NOW + 600_000 });
    expect(freeAt(once, true, NOW)).toBe(NOW + 600_000);
    // A cooldown outlives the window it began in.
    expect(freeAt(limitedBy(newBucket(NOW), 3600, NOW), true, NOW + WINDOW_MS)).toBe(NOW + 3600_000);
    let low = newBucket(NOW);
    for (let i = 0; i < 20; i++) low = limitedBy(low, 1, NOW + i * WINDOW_MS);
    expect(low.budget).toBe(MIN_BUDGET);
  });

  it("earns more only from a window it used up without a no", () => {
    expect(rolled(spent(newBucket(NOW), START_BUDGET, NOW), NOW + WINDOW_MS).budget).toBe(105);
    expect(rolled(spent(newBucket(NOW), 5, NOW), NOW + WINDOW_MS).budget).toBe(START_BUDGET);
    expect(rolled(limitedBy(spent(newBucket(NOW), 200, NOW), 1, NOW), NOW + WINDOW_MS).budget).toBe(70);
    expect(rolled({ ...newBucket(NOW), budget: MAX_BUDGET, used: MAX_BUDGET }, NOW + WINDOW_MS).budget).toBe(MAX_BUDGET);
  });

  it("starts over when the clock was set back", () => {
    expect(freeAt(spent(newBucket(NOW), START_BUDGET, NOW), true, NOW - DAY)).toBe(0);
  });

  it("counts a pasted link for the site it points to", () => {
    expect(siteKey({ site: "x", account: "a" })).toBe("x");
    expect(siteKey({ site: "url", account: "https://x.com/a/likes" })).toBe("x");
    expect(siteKey({ site: "url", account: "https://fapello.com/a/" })).toBe("fapello.com");
  });
});

describe("update pace", () => {
  const every = (gap: number, count = 10, newest = NOW) => Array.from({ length: count }, (_, i) => newest - i * gap);

  it("is half the usual gap, within 6 hours and 14 days", () => {
    expect(paceOf(every(4 * DAY), NOW)).toBe(2 * DAY);
    expect(paceOf(every(HOUR), NOW)).toBe(MIN_PACE_MS);
    expect(paceOf(every(90 * DAY), NOW)).toBe(MAX_PACE_MS);
    expect(paceOf([NOW, NOW - DAY], NOW)).toBeUndefined();
  });

  it("slows down for an account that went silent", () => {
    expect(paceOf(every(HOUR, 10, NOW - 60 * DAY), NOW)).toBe(6 * DAY);
  });

  it("calls an account due once its pace has passed, and puts the most overdue first", () => {
    expect(overdue(NOW - 3 * DAY, 2 * DAY, NOW)).toBeGreaterThan(1);
    expect(overdue(NOW - DAY, 2 * DAY, NOW)).toBeLessThan(1);
    // Yesterday's pass ended a few minutes after it began.
    expect(overdue(NOW - DAY + 10 * 60_000, DAY, NOW)).toBeGreaterThan(1);
    expect(overdue(undefined, DAY, NOW)).toBeGreaterThan(overdue(NOW - 13 * DAY, MIN_PACE_MS, NOW));
    expect(overdue(NOW, undefined, NOW)).toBeGreaterThanOrEqual(1);
  });
});
