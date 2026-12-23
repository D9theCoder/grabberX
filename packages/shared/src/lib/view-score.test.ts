import { describe, expect, it } from "vitest";
import { parseViewScore, SITTING_MS, VIEW_HALF_LIFE_DAYS, viewed, viewScoreAt } from "./view-score";

const DAY = 24 * 60 * 60_000;

describe("view score", () => {
  it("counts one sitting once, halves it every half-life, and reads back only what it wrote", () => {
    const first = viewed(undefined, 0);
    expect(viewScoreAt(first, 0)).toBe(1);
    expect(viewScoreAt(first, VIEW_HALF_LIFE_DAYS * DAY)).toBeCloseTo(0.5);
    expect(viewScoreAt(undefined, 0)).toBe(0);

    let views = viewed(undefined, 0);
    views = viewed(views, 10 * 60_000);
    views = viewed(views, 35 * 60_000);
    expect(views.score).toBe(1);
    expect(views.lastAt).toBe(35 * 60_000);
    views = viewed(views, 35 * 60_000 + SITTING_MS);
    expect(viewScoreAt(views, 35 * 60_000 + SITTING_MS)).toBeCloseTo(2, 2);

    expect(parseViewScore({ score: 2, at: 1, lastAt: 3 })).toEqual({ score: 2, at: 1, lastAt: 3 });
    expect(parseViewScore({ score: "2", at: 1, lastAt: 3 })).toBeUndefined();
    expect(parseViewScore(null)).toBeUndefined();
  });
});
