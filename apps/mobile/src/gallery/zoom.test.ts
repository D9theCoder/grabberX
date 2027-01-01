import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { clampPan, doubleTapTarget, leavesDown, pageAfterSwipe, pinchStep, resistPan } from "./zoom";

describe("zoom geometry", () => {
  it("zooms toward the tapped spot and stops at the picture's edges", () => {
    // A square picture on a 400 x 800 screen is 400 tall at 1x, so at 2x it just fills the height.
    expect(clampPan(999, 999, 2, 1, 400, 800)).toEqual({ x: 200, y: 0 });
    expect(clampPan(-999, -999, 3, 1, 400, 800)).toEqual({ x: -400, y: -200 });

    expect(doubleTapTarget(2.5, 200, 0, 1, 400, 800)).toEqual({ scale: 2.5, x: -300, y: 0 });
  });
});

describe("pinchStep", () => {
  const start = { x: 30, y: -10, scale: 1.5 };
  /** Where the point of the picture at (u, v) from its middle is on screen. */
  const at = (zoom: typeof start, u: number, v: number) => ({ x: zoom.x + u * zoom.scale, y: zoom.y + v * zoom.scale });

  it("keeps the same spot of the picture between the fingers as they spread and move", () => {
    const before = { x: 60, y: 40, count: 2 };
    const now = { x: 85, y: 10, count: 2 };
    const next = pinchStep(start, 1.2, before, now);
    const spot = { u: (before.x - start.x) / start.scale, v: (before.y - start.y) / start.scale };
    expect(next.scale).toBeCloseTo(1.8);
    expect(at(next, spot.u, spot.v).x).toBeCloseTo(now.x);
    expect(at(next, spot.u, spot.v).y).toBeCloseTo(now.y);
  });

  it("doesn't jump when a third finger lands, and stops a little past both limits", () => {
    expect(pinchStep(start, 1, { x: 0, y: 0, count: 2 }, { x: 90, y: 90, count: 3 })).toEqual(start);

    const still = { x: 0, y: 0, count: 2 };
    expect(pinchStep(start, 100, still, still).scale).toBe(5);
    expect(pinchStep(start, 0.01, still, still).scale).toBe(0.7);
  });
});

describe("pageAfterSwipe", () => {
  it.each([
    [5.5, 0, 6],
    [5.1, -900, 6],
    [4.9, 900, 4],
    [4.4, 0, 4],
    [5.1, 900, 5],
  ])("from page 5 at %d with velocity %d lands on %d", (position, velocity, expected) => {
    expect(pageAfterSwipe(5, 10, position, velocity, 400)).toBe(expected);
  });
});

describe("a finger past the edge", () => {
  const place = fc.integer({ min: -3000, max: 3000 });
  holds("the picture follows it all the way inside, less and less past the edge, and never turns back", [place, place, fc.integer({ min: 10, max: 40 })], (x, further, tenths) => {
    const scale = tenths / 10;
    const pan = (to: number) => resistPan(to, 0, scale, 1, 400, 800).x;
    const kept = clampPan(x, 0, scale, 1, 400, 800).x;
    const [near, far] = [Math.min(x, further), Math.max(x, further)];
    return (kept === x ? pan(x) === x : Math.abs(pan(x)) >= Math.abs(kept) && Math.abs(pan(x)) < Math.abs(x)) && pan(near) <= pan(far);
  });
});

describe("leavesDown", () => {
  holds("a pull that turns back up stays, whatever its length, and more pull or speed never keeps a file that would leave", [fc.integer({ min: 0, max: 900 }), fc.integer({ min: -4000, max: 4000 }), fc.nat(500)], (y, speed, more) =>
    (speed > -100 || !leavesDown(y, speed)) && (!leavesDown(y, speed) || (leavesDown(y + more, speed) && leavesDown(y, speed + more))));

  it("goes by where the file is headed", () => {
    expect([leavesDown(150, 0), leavesDown(100, 0), leavesDown(30, 1200)]).toEqual([true, false, true]);
  });
});
