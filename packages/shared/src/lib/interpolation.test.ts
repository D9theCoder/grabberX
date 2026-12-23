import { describe, expect, it } from "vitest";
import { DEFAULT_INTERPOLATION, engineOptions, interpolationSettingsSchema, lsfgQuality, needsInterpolation, workingSize } from "./interpolation";
const settings = (patch: object) => interpolationSettingsSchema.parse(patch);
const read = (options: ReturnType<typeof engineOptions>) => ({
  super: JSON.parse(options.super),
  analyse: JSON.parse(options.analyse),
  smooth: JSON.parse(options.smooth),
  halfSearch: options.halfSearch,
});
const parsed = (patch: object, fps = 30) => read(engineOptions(settings(patch), fps));

describe("engineOptions", () => {
  it("sends the balanced preset at 60 fps by default, and keeps a video at the target rate", () => {
    expect(parsed(DEFAULT_INTERPOLATION)).toEqual({
      super: { gpu: 1 },
      analyse: { block: { overlap: 3 } },
      smooth: { algo: 23, mask: { peel: true }, scene: { mode: 0, force13: false }, rate: { num: 60, den: 1, abs: true } },
      halfSearch: false,
    });

    expect(parsed({}, 60).smooth.rate).toEqual({ num: 1, den: 1 });
    expect(needsInterpolation({ target: "60" }, 59.94)).toBe(false);
    expect(needsInterpolation({ target: "x2" }, 60)).toBe(true);

    const options = engineOptions(settings({ target: "60" }), 30, 60, { num: 240, den: 1 });
    expect(JSON.parse(options.smooth).rate).toEqual({ num: 240, den: 1, abs: true });
  });

  it("merges extra parameters last, and drops what it does not know", () => {
    expect(parsed({ extra: { smooth: '{"algo": 2, "mask": {"cover": 80}}' } }).smooth).toMatchObject({ algo: 2, mask: { cover: 80 } });
    expect(parsed({ extra: { smooth: "nope" } }).smooth.algo).toBe(23);
    expect(settings({ values: { "smooth.nope": 1, __proto__x: true } }).values).toEqual({});
    expect(parsed({ values: { "analyse.refine.thsad": 1000 } }).analyse.refine).toEqual([{ thsad: 1000 }]);
    expect(parsed({ values: { "smooth.mask.peel": true, "smooth.mask.peel.limit": 6 } }).smooth.mask.peel).toEqual({ limit: 6 });
    expect(parsed({ values: { "smooth.mask.still": false, "smooth.mask.still.edge": 5 } }).smooth.mask.still).toBe(false);
  });
});

describe("a phone's presets", () => {
  const phone = (patch: object) => read(engineOptions(settings(patch), 30, 60, undefined, "phone"));

  it("is light on a phone unless chosen, with small blocks only while it searches at half size", () => {
    expect(phone({ preset: "best" })).toMatchObject({ analyse: { block: { w: 8, h: 8 }, fast: 1 }, halfSearch: true });
    expect(phone({ preset: "best", halfSearch: false })).toMatchObject({ analyse: { block: { w: 16, h: 16 } }, halfSearch: false });

    expect(lsfgQuality(settings({}))).toEqual({ flowScale: 1, performance: false });
    expect(lsfgQuality(settings({}), "phone")).toEqual({ flowScale: 0.75, performance: true });
    expect(lsfgQuality(settings({ lsfgFlowScale: 0.5, lsfgPerformance: false }), "phone")).toEqual({ flowScale: 0.5, performance: false });
  });
});

describe("workingSize", () => {
  it.each([
    ["1080", 2160, 3840, 1080, 1920, true],
    ["1080", 3840, 1600, 1920, 800, true],
    ["1080", 2160, 2160, 1080, 1080, true],
    // Never scaled up, and both sides even.
    ["1080", 721, 481, 720, 480, false],
  ] as const)("works at %s for %i×%i on %i×%i", (size, fromWidth, fromHeight, width, height, scaled) => {
    expect(workingSize(size, fromWidth, fromHeight)).toEqual({ width, height, scaled });
  });
});
