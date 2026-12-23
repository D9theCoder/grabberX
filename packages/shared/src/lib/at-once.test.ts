import { describe, expect, it } from "vitest";
import { AT_ONCE_CHOICES, AT_ONCE_MAX, atOnceIndex, parsePcLimits, PC_LIMITS_BEFORE } from "./at-once";

describe("the choices of how many at once", () => {
  it("place a number at the closest stop, and go by an older PC when nothing usable was said", () => {
    expect(AT_ONCE_CHOICES[atOnceIndex(3)]).toBe(3);
    expect(AT_ONCE_CHOICES[atOnceIndex(5)]).toBe(4);
    expect(AT_ONCE_CHOICES[atOnceIndex(110)]).toBe(96);
    expect(AT_ONCE_CHOICES[atOnceIndex(9999)]).toBe(AT_ONCE_MAX);

    for (const value of [undefined, null, "128", { transfers: 0, parallel: 2.5 }]) expect(parsePcLimits(value)).toEqual(PC_LIMITS_BEFORE);
    expect(parsePcLimits({ transfers: 5000, parallel: 8 })).toEqual({ transfers: AT_ONCE_MAX, parallel: 8 });
  });
});
