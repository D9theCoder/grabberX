import { describe, expect, it } from "vitest";
import { FADE_THRESHOLD, fadeStep } from "./pinch-fade";

describe("fadeStep", () => {
  it("steps once the fingers close past the threshold, measured from the last step", () => {
    expect(fadeStep(1 / FADE_THRESHOLD, 1)).toBe(1);
    expect(fadeStep(0.2, 1)).toBe(1);

    expect(fadeStep(1.4, 1.4)).toBe(0);
    expect(fadeStep(1.4 * FADE_THRESHOLD, 1.4)).toBe(-1);
    expect(fadeStep(1, 1.4)).toBe(1);
    // After a step taken at 1.4, closing back a little takes no step yet.
    expect(fadeStep(1.2, 1.4)).toBe(0);
  });

  it("ignores a scale that is zero, negative or not a number", () => {
    expect(fadeStep(0, 1)).toBe(0);
    expect(fadeStep(-2, 1)).toBe(0);
    expect(fadeStep(Number.NaN, 1)).toBe(0);
    expect(fadeStep(2, 0)).toBe(0);
    expect(fadeStep(2, Number.NaN)).toBe(0);
  });
});
