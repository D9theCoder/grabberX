import { describe, expect, it } from "vitest";
import { compareViews, parseViewScore, SITTING_MS, VIEW_HALF_LIFE_DAYS, viewed, viewScoreAt } from "./view-score";

const DAY = 24 * 60 * 60_000;

describe("view score", () => {
  it("counts a visit as one and halves it every half-life", () => {
    const first = viewed(undefined, 0);
    expect(viewScoreAt(first, 0)).toBe(1);
    expect(viewScoreAt(first, VIEW_HALF_LIFE_DAYS * DAY)).toBeCloseTo(0.5);
    expect(viewScoreAt(undefined, 0)).toBe(0);
  });

  it("counts visits in one sitting once", () => {
    let views = viewed(undefined, 0);
    views = viewed(views, 10 * 60_000);
    views = viewed(views, 35 * 60_000);
    expect(views.score).toBe(1);
    expect(views.lastAt).toBe(35 * 60_000);
    views = viewed(views, 35 * 60_000 + SITTING_MS);
    expect(viewScoreAt(views, 35 * 60_000 + SITTING_MS)).toBeCloseTo(2, 2);
  });

  it("ranks a few visits this week above more visits long ago", () => {
    const now = 60 * DAY;
    let old: ReturnType<typeof viewed> | undefined;
    for (let day = 0; day < 10; day++) old = viewed(old, day * DAY);
    let recent: ReturnType<typeof viewed> | undefined;
    for (let day = 55; day < 60; day++) recent = viewed(recent, day * DAY);
    expect(viewScoreAt(recent, now)).toBeGreaterThan(viewScoreAt(old, now));
  });

  it("reads back only what it wrote", () => {
    expect(parseViewScore({ score: 2, at: 1, lastAt: 3 })).toEqual({ score: 2, at: 1, lastAt: 3 });
    expect(parseViewScore({ score: "2", at: 1, lastAt: 3 })).toBeUndefined();
    expect(parseViewScore(null)).toBeUndefined();
  });

  it("treats near scores as equal", () => {
    expect(compareViews(1, 1.005)).toBe(0);
    expect(compareViews(1, 2)).toBeGreaterThan(0);
  });
});
