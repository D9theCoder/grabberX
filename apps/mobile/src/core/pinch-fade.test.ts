import { describe, expect, it } from "vitest";
import { FADE_THRESHOLD, fadeStep } from "./pinch-fade";

describe("fadeStep", () => {
  it("does nothing until the fingers have gone far enough", () => {
    expect(fadeStep(1, 1)).toBe(0);
    expect(fadeStep(1.1, 1)).toBe(0);
    expect(fadeStep(0.9, 1)).toBe(0);
    expect(fadeStep(FADE_THRESHOLD * 0.99, 1)).toBe(0);
  });

  it("goes to fewer across once the fingers spread past the threshold", () => {
    expect(fadeStep(FADE_THRESHOLD, 1)).toBe(-1);
    expect(fadeStep(3, 1)).toBe(-1);
  });

  it("goes to more across once the fingers close past the threshold", () => {
    expect(fadeStep(1 / FADE_THRESHOLD, 1)).toBe(1);
    expect(fadeStep(0.2, 1)).toBe(1);
  });

  it("measures from the scale where the last step was taken", () => {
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
