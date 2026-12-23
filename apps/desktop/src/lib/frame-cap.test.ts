import { afterEach, expect, it } from "vitest";
import { createFrameCap, FRAME_CAP } from "./frame-cap";

/** Frames drawn in a second on a screen of `hz`, and whether they all come the same number of refreshes apart. */
function run(hz: number) {
  const tooSoon = createFrameCap();
  const drawn: number[] = [];
  let last = 0;
  for (let refresh = 1; refresh <= hz; refresh++) {
    // A real screen's clock is never exact.
    const now = 1000 + (refresh * 1000) / hz + (refresh % 3) * 0.05;
    if (tooSoon(now, last)) continue;
    last = now;
    drawn.push(refresh);
  }
  const steps = drawn.slice(1).map((refresh, at) => refresh - drawn[at]!);
  return { frames: drawn.length, even: new Set(steps).size === 1 };
}

afterEach(() => {
  FRAME_CAP.on = true;
});

it.each([
  [60, 60],
  [75, 75],
  [90, 90],
  [180, 60],
])("draws at least 60 evenly spaced frames a second on a %i Hz screen", (hz, expected) => {
  const { frames, even } = run(hz);
  expect(Math.abs(frames - expected)).toBeLessThanOrEqual(1);
  expect(even).toBe(true);
});

it("draws every refresh when the cap is off", () => {
  FRAME_CAP.on = false;
  expect(run(144).frames).toBe(144);
});
