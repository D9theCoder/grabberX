import { describe, expect, it } from "vitest";
import { clampPan, doubleTapTarget, pageAfterSwipe, zoomAround } from "./zoom";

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
