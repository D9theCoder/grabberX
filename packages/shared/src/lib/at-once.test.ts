import { describe, expect, it } from "vitest";
import { AT_ONCE_CHOICES, AT_ONCE_MAX, atOnceChoices, atOnceIndex, parsePcLimits, PC_LIMITS_BEFORE, PC_LIMITS_NOW } from "./at-once";

describe("the choices of how many at once", () => {
  it("run from 1 to 128", () => {
    expect(AT_ONCE_CHOICES[0]).toBe(1);
    expect(AT_ONCE_CHOICES.at(-1)).toBe(128);
    expect([...AT_ONCE_CHOICES].sort((a, b) => a - b)).toEqual([...AT_ONCE_CHOICES]);
  });

  it("place a number saved by another version at the closest stop", () => {
    expect(AT_ONCE_CHOICES[atOnceIndex(3)]).toBe(3);
    expect(AT_ONCE_CHOICES[atOnceIndex(5)]).toBe(4);
    expect(AT_ONCE_CHOICES[atOnceIndex(110)]).toBe(96);
    expect(AT_ONCE_CHOICES[atOnceIndex(9999)]).toBe(AT_ONCE_MAX);
  });

  it("end where a PC's own limit does", () => {
    expect(atOnceChoices(4)).toEqual([1, 2, 3, 4]);
    expect(atOnceChoices(0)).toEqual([1]);
  });
});

describe("parsePcLimits", () => {
  it("reads what this PC says", () => {
    expect(parsePcLimits(JSON.parse(JSON.stringify(PC_LIMITS_NOW)))).toEqual(PC_LIMITS_NOW);
  });

  it("goes by an older PC when nothing, or nothing usable, was said", () => {
    for (const value of [undefined, null, "128", { transfers: 0, parallel: 2.5 }]) expect(parsePcLimits(value)).toEqual(PC_LIMITS_BEFORE);
    expect(parsePcLimits({ transfers: 5000, parallel: 8 })).toEqual({ transfers: AT_ONCE_MAX, parallel: 8 });
  });
});
