import { describe, expect, it } from "vitest";
import {
  anchoredScroll,
  containRect,
  decayedVelocity,
  flipDelta,
  heroFrame,
  isFlipNoop,
  isNotchWheel,
  nearestRectId,
  rubberBand,
  scaledAround,
  settleDuration,
  settleEasing,
  smoothToward,
  springCurve,
  SPRINGS,
  VelocityTracker,
  visualRect,
  WHEEL_STEP_START,
  wheelStep,
} from "./motion";

describe("springCurve", () => {
  it("starts at 0, ends at exactly 1 and settles in a sensible time", () => {
    for (const spec of Object.values(SPRINGS)) {
      const { easing, duration } = springCurve(spec);
      const values = easing.slice("linear(".length, -1).split(", ").map(Number);
      expect(values[0]).toBe(0);
      expect(values.at(-1)).toBe(1);
      expect(duration).toBeGreaterThanOrEqual(120);
      expect(duration).toBeLessThan(1200);
    }
  });

  it("overshoots a little for the hero and more for the pop, never for a critically damped spring", () => {
    const peak = (spec: { damping: number; response: number }) =>
      Math.max(...springCurve(spec).easing.slice(7, -1).split(", ").map(Number));
    expect(peak(SPRINGS.hero)).toBeGreaterThan(1.003);
    expect(peak(SPRINGS.hero)).toBeLessThan(1.04);
    expect(peak(SPRINGS.pop)).toBeGreaterThan(peak(SPRINGS.hero));
    expect(peak({ damping: 1, response: 0.4 })).toBeLessThanOrEqual(1);
  });
});

describe("rubberBand", () => {
  it("is zero at rest, grows slower than the finger and never reaches the dimension", () => {
    expect(rubberBand(0, 400)).toBe(0);
    expect(rubberBand(100, 400)).toBeLessThan(100);
    expect(rubberBand(100, 400)).toBeGreaterThan(0);
    expect(rubberBand(100000, 400)).toBeLessThan(400);
    expect(rubberBand(200, 400)).toBeGreaterThan(rubberBand(100, 400));
    expect(rubberBand(-100, 400)).toBe(-rubberBand(100, 400));
  });

  it("gets progressively stiffer", () => {
    const first = rubberBand(100, 400) - rubberBand(0, 400);
    const later = rubberBand(500, 400) - rubberBand(400, 400);
    expect(later).toBeLessThan(first);
  });
});

describe("settleDuration and settleEasing", () => {
  it("takes distance over speed, clamped to 180 to 380 ms", () => {
    expect(settleDuration(300, 1)).toBe(300);
    expect(settleDuration(300, 5)).toBe(180);
    expect(settleDuration(300, 0.1)).toBe(380);
    expect(settleDuration(300, 0)).toBe(380);
  });

  it("matches the release speed in the curve's first slope", () => {
    const easing = settleEasing(400, 2, 250);
    const [x1, y1] = easing.slice("cubic-bezier(".length, -1).split(", ").map(Number);
    expect(y1! / x1!).toBeCloseTo((2 * 250) / 400, 1);
    expect(settleEasing(0.2, 2, 250)).toContain("cubic-bezier");
  });
});

describe("smoothToward", () => {
  it("closes about 63 percent of the gap per time constant and never overshoots", () => {
    expect(smoothToward(0, 100, 120, 120)).toBeCloseTo(63.2, 0);
    expect(smoothToward(0, 100, 0, 120)).toBe(0);
    expect(smoothToward(0, 100, 100000, 120)).toBeCloseTo(100, 5);
  });
});

describe("wheel detection", () => {
  it("treats mouse notches as notches and a trackpad pinch's small deltas as continuous", () => {
    expect(isNotchWheel({ deltaY: 100, deltaMode: 0 })).toBe(true);
    expect(isNotchWheel({ deltaY: 3, deltaMode: 1 })).toBe(true);
    expect(isNotchWheel({ deltaY: -2.4, deltaMode: 0 })).toBe(false);
  });
});

describe("VelocityTracker", () => {
  it("reports px per ms over the recent window and zero after a rest", () => {
    const tracker = new VelocityTracker();
    tracker.push(0, 0, 0);
    tracker.push(50, 20, 50);
    tracker.push(100, 40, 100);
    expect(tracker.velocity(100)).toEqual({ x: 1, y: 0.4 });
    expect(tracker.velocity(400)).toEqual({ x: 0, y: 0 });
  });

  it("forgets samples older than the window", () => {
    const tracker = new VelocityTracker();
    tracker.push(0, 0, 0);
    tracker.push(1000, 0, 500);
    tracker.push(1010, 0, 550);
    tracker.push(1020, 0, 600);
    expect(tracker.velocity(600).x).toBeCloseTo(0.2, 5);
  });
});

describe("decayedVelocity", () => {
  it("falls off exponentially", () => {
    expect(decayedVelocity(2, 0)).toBe(2);
    expect(decayedVelocity(2, 325)).toBeCloseTo(2 / Math.E, 5);
  });
});

describe("FLIP rect math", () => {
  const from = { left: 0, top: 0, width: 100, height: 100 };
  const to = { left: 50, top: 200, width: 50, height: 50 };

  it("builds the transform that shows the new box as the old one", () => {
    expect(flipDelta(from, to)).toEqual({ x: -50, y: -200, sx: 2, sy: 2 });
  });

  it("is a no-op for an unmoved box", () => {
    expect(isFlipNoop(flipDelta(from, from))).toBe(true);
    expect(isFlipNoop(flipDelta(from, to))).toBe(false);
  });

  it("recovers a mid-flight position from the running matrix", () => {
    expect(visualRect(to, { a: 2, d: 2, e: -50, f: -200 })).toEqual(from);
  });

  it("scales a rect around the pinch origin", () => {
    expect(scaledAround({ left: 100, top: 100, width: 50, height: 50 }, 2, { x: 100, y: 100 })).toEqual({
      left: 100,
      top: 100,
      width: 100,
      height: 100,
    });
    expect(scaledAround({ left: 200, top: 100, width: 50, height: 50 }, 0.5, { x: 100, y: 100 })).toEqual({
      left: 150,
      top: 100,
      width: 25,
      height: 25,
    });
  });

  it("finds the rect under a point, else the nearest", () => {
    const rects = new Map([
      ["a", { left: 0, top: 0, width: 10, height: 10 }],
      ["b", { left: 20, top: 0, width: 10, height: 10 }],
    ]);
    expect(nearestRectId(rects, 25, 5)).toBe("b");
    expect(nearestRectId(rects, 14, 5)).toBe("a");
    expect(nearestRectId(new Map(), 0, 0)).toBeNull();
  });
});

describe("anchoredScroll", () => {
  it("keeps the anchored point at the same height on screen", () => {
    const oldRect = { left: 0, top: 1000, width: 100, height: 100 };
    const newRect = { left: 0, top: 400, width: 60, height: 60 };
    const scroll = anchoredScroll({ gridTop: 80, oldRect, newRect, y: 1050, scroll: 900 });
    // The point sat at 80 + 1050 - 900 = 230 from the top of the window; in the new layout it is 80 + 400 + 30.
    expect(scroll).toBe(80 + 400 + 30 - 230);
  });

  it("never scrolls above the top", () => {
    const rect = { left: 0, top: 0, width: 10, height: 10 };
    expect(anchoredScroll({ gridTop: 0, oldRect: rect, newRect: rect, y: 5, scroll: -200 })).toBe(0);
  });
});

describe("containRect and heroFrame", () => {
  const stage = { left: 0, top: 50, width: 400, height: 600 };

  it("fits a wide picture to the width and centres it", () => {
    expect(containRect(stage, 2)).toEqual({ left: 0, top: 250, width: 400, height: 200 });
    expect(containRect(stage, 0.5)).toEqual({ left: 50, top: 50, width: 300, height: 600 });
  });

  it("covers a square tile with the picture and clips to the tile, so the crop does not squish", () => {
    const fit = containRect(stage, 2);
    const tile = { left: 10, top: 20, width: 100, height: 100 };
    const frame = heroFrame(tile, fit);
    // scale = max(100/400, 100/200) = 0.5; the tile's centre is (60, 70), the picture's is (200, 350).
    expect(frame.transform).toBe("translate3d(-140px, -280px, 0) scale(0.5)");
    // Visible part: 100 / 0.5 = 200 px of a 400 x 200 box, so 100 px trimmed from each side and none top and bottom.
    expect(frame.clipPath).toBe("inset(0px 100px 0px 100px)");
  });
});

describe("wheelStep", () => {
  it("steps once per mouse notch and holds back an immediate second one", () => {
    const first = wheelStep(WHEEL_STEP_START, { deltaY: -100, deltaMode: 0 }, 1000);
    expect(first.step).toBe(-1);
    const second = wheelStep(first.state, { deltaY: -100, deltaMode: 0 }, 1100);
    expect(second.step).toBe(0);
    const third = wheelStep(second.state, { deltaY: 100, deltaMode: 0 }, 1500);
    expect(third.step).toBe(1);
  });

  it("adds up a trackpad pinch's small deltas into one step", () => {
    let state = WHEEL_STEP_START;
    const steps: number[] = [];
    for (let at = 0; at < 12; at++) {
      const result = wheelStep(state, { deltaY: 8, deltaMode: 0 }, 1000 + at * 16);
      state = result.state;
      steps.push(result.step);
    }
    expect(steps.filter((step) => step === 1)).toHaveLength(1);
    expect(steps.indexOf(1)).toBeGreaterThan(3);
  });
});
