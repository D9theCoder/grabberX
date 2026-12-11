import { describe, expect, it } from "vitest";
import { clampPan, doubleTapTarget, pageAfterSwipe, pinchStep, zoomAround } from "./zoom";

describe("zoom geometry", () => {
  it("allows no panning at rest", () => {
    expect(clampPan(50, 50, 1, 1, 400, 800)).toEqual({ x: 0, y: 0 });
  });

  it("stops a zoomed picture at its edges", () => {
    // A square picture on a 400 x 800 screen is 400 tall at 1x, so at 2x it just fills the height.
    expect(clampPan(999, 999, 2, 1, 400, 800)).toEqual({ x: 200, y: 0 });
    expect(clampPan(-999, -999, 3, 1, 400, 800)).toEqual({ x: -400, y: -200 });
  });

  it("keeps the point under the fingers where it is", () => {
    const next = zoomAround({ x: 0, y: 0, scale: 1 }, 2, 100, -50);
    expect(next).toEqual({ scale: 2, x: -100, y: 50 });
  });

  it("zooms a double tap toward the tapped spot without leaving the picture", () => {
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

  it("moves one for one with two fingers that don't spread", () => {
    expect(pinchStep(start, 1, { x: 0, y: 0, count: 2 }, { x: 12, y: -7, count: 2 })).toEqual({ x: 42, y: -17, scale: 1.5 });
  });

  it("adds up over many frames to the movement of the fingers, once", () => {
    let zoom = start;
    for (let frame = 0; frame < 10; frame++) {
      zoom = pinchStep(zoom, 1, { x: frame * 5, y: 0, count: 2 }, { x: (frame + 1) * 5, y: 0, count: 2 });
    }
    expect(zoom.x).toBeCloseTo(start.x + 50);
  });

  it("doesn't jump when a third finger lands and moves the middle", () => {
    expect(pinchStep(start, 1, { x: 0, y: 0, count: 2 }, { x: 90, y: 90, count: 3 })).toEqual(start);
  });

  it("leaves the last finger to the pan", () => {
    expect(pinchStep(start, 1, { x: 0, y: 0, count: 2 }, { x: 90, y: 90, count: 1 })).toEqual(start);
  });

  it("stops a little past both limits", () => {
    const still = { x: 0, y: 0, count: 2 };
    expect(pinchStep(start, 100, still, still).scale).toBe(5);
    expect(pinchStep(start, 0.01, still, still).scale).toBe(0.7);
  });
});

describe("pageAfterSwipe", () => {
  it.each([
    [5.5, 0, 6],
    [5.1, 0, 5],
    [5.1, -900, 6],
    [4.9, 900, 4],
    [4.4, 0, 4],
    [5.1, 900, 5],
  ])("from page 5 at %d with velocity %d lands on %d", (position, velocity, expected) => {
    expect(pageAfterSwipe(5, 10, position, velocity, 400)).toBe(expected);
  });

  it("stays inside the files", () => {
    expect(pageAfterSwipe(0, 3, -0.5, 900, 400)).toBe(0);
    expect(pageAfterSwipe(2, 3, 2.5, -900, 400)).toBe(2);
  });
});
