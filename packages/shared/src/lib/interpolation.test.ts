import { describe, expect, it } from "vitest";
import {
  algorithmOf,
  DEFAULT_INTERPOLATION,
  engineOptions,
  interpolationSettingsSchema,
  isLiveEngine,
  lsfgQuality,
  methodOf,
  needsInterpolation,
  phoneHalfSearch,
  speedFps,
  withAlgorithm,
  withMethod,
  workingSize,
} from "./interpolation";

const PRESETS = ["fast", "balanced", "best"] as const;
const settings = (patch: object) => interpolationSettingsSchema.parse(patch);
const read = (options: ReturnType<typeof engineOptions>) => ({
  super: JSON.parse(options.super),
  analyse: JSON.parse(options.analyse),
  smooth: JSON.parse(options.smooth),
  halfSearch: options.halfSearch,
});
const parsed = (patch: object, fps = 30) => read(engineOptions(settings(patch), fps));

describe("engineOptions", () => {
  it("sends the balanced preset at 60 fps by default", () => {
    expect(parsed(DEFAULT_INTERPOLATION)).toEqual({
      super: { gpu: 1 },
      analyse: { block: { overlap: 3 } },
      smooth: { algo: 23, mask: { peel: true }, scene: { mode: 0, force13: false }, rate: { num: 60, den: 1, abs: true } },
      halfSearch: false,
    });
  });

  it("puts a person's choices over the preset", () => {
    const options = parsed({ preset: "fast", halfSearch: false, values: { "smooth.algo": 23, "analyse.block.size": 1608 } });
    expect(options.smooth.algo).toBe(23);
    expect(options.analyse.block).toEqual({ w: 16, h: 8 });
    expect(options.halfSearch).toBe(false);
  });

  it("wraps refine in the list the library reads", () => {
    expect(parsed({ values: { "analyse.refine.thsad": 1000 } }).analyse.refine).toEqual([{ thsad: 1000 }]);
  });

  it("turns a mask switch into an object when one of its numbers is set, unless it is off", () => {
    expect(parsed({ values: { "smooth.mask.peel": true, "smooth.mask.peel.limit": 6 } }).smooth.mask.peel).toEqual({ limit: 6 });
    expect(parsed({ values: { "smooth.mask.still": false, "smooth.mask.still.edge": 5 } }).smooth.mask.still).toBe(false);
  });

  it("keeps a video at the target rate", () => {
    expect(parsed({}, 60).smooth.rate).toEqual({ num: 1, den: 1 });
    expect(needsInterpolation({ target: "60" }, 59.94)).toBe(false);
    expect(needsInterpolation({ target: "x2" }, 60)).toBe(true);
  });

  it("asks for the screen's rate when the target follows it", () => {
    expect(read(engineOptions(settings({ target: "screen" }), 30, 165)).smooth.rate).toEqual({ num: 165, den: 1, abs: true });
    expect(needsInterpolation({ target: "screen" }, 143.9, 144)).toBe(false);
    expect(needsInterpolation({ target: "screen" }, 144, 165)).toBe(true);
    expect(needsInterpolation({ target: "screen" }, 60)).toBe(false);
  });

  it("merges extra parameters last and ignores bad ones", () => {
    expect(parsed({ extra: { smooth: '{"algo": 2, "mask": {"cover": 80}}' } }).smooth).toMatchObject({ algo: 2, mask: { cover: 80 } });
    expect(parsed({ extra: { smooth: "nope" } }).smooth.algo).toBe(23);
  });

  it("drops options it does not know", () => {
    expect(settings({ values: { "smooth.nope": 1, __proto__x: true } }).values).toEqual({});
  });
});

describe("a phone's presets", () => {
  const phone = (patch: object) => read(engineOptions(settings(patch), 30, 60, undefined, "phone"));

  it("never lifts overlays, which reads further ahead than a phone holds", () => {
    for (const preset of PRESETS) {
      for (const halfSearch of [true, false]) expect(phone({ preset, halfSearch }).smooth.mask).toBeUndefined();
    }
  });

  it("takes small blocks only while it searches at half size", () => {
    expect(phone({ preset: "best" })).toMatchObject({ analyse: { block: { w: 8, h: 8 }, fast: 1 }, halfSearch: true });
    expect(phone({ preset: "best", halfSearch: false })).toMatchObject({ analyse: { block: { w: 16, h: 16 } }, halfSearch: false });
  });

  it("searches at half size for every preset unless overridden", () => {
    for (const preset of PRESETS) {
      expect(phoneHalfSearch(settings({ preset }))).toBe(true);
      expect(phoneHalfSearch(settings({ preset, halfSearch: false }))).toBe(false);
    }
  });
});

describe("LSFG", () => {
  it("is light on a phone and whole on the PC unless chosen", () => {
    expect(lsfgQuality(settings({}))).toEqual({ flowScale: 1, performance: false });
    expect(lsfgQuality(settings({}), "phone")).toEqual({ flowScale: 0.75, performance: true });
    expect(lsfgQuality(settings({ lsfgFlowScale: 0.5, lsfgPerformance: false }), "phone")).toEqual({ flowScale: 0.5, performance: false });
  });

  it("plays while it is made, like open-svpflow", () => {
    expect(isLiveEngine("lsfg")).toBe(true);
    expect(isLiveEngine("rife")).toBe(false);
  });
});

describe("workingSize", () => {
  it.each([
    ["1080", 2160, 3840, 1080, 1920, true],
    ["1080", 3840, 1600, 1920, 800, true],
    ["1080", 2160, 2160, 1080, 1080, true],
    ["1440", 2160, 3840, 1440, 2560, true],
    // Never scaled up, and both sides even.
    ["1080", 721, 481, 720, 480, false],
    ["full", 2160, 3840, 2160, 3840, false],
  ] as const)("works at %s for %i×%i on %i×%i", (size, fromWidth, fromHeight, width, height, scaled) => {
    expect(workingSize(size, fromWidth, fromHeight)).toEqual({ width, height, scaled });
  });

  it("defaults to 1080", () => {
    expect(settings({}).size).toBe("1080");
  });
});

describe("matching the playback speed", () => {
  it.each([
    ["120", 60, 0.5, 240],
    ["120", 60, 2, 60],
    ["screen", 165, 0.75, 220],
    ["x2", 60, 0.25, 240],
    // Stops at the most that was tried, and asks for nothing the video already has.
    ["120", 60, 0.1, 600],
    ["60", 60, 2, null],
  ])("target %s on a %i Hz screen at %f× asks for %s fps", (target, screen, speed, fps) => {
    expect(speedFps(settings({ target }), 30, screen, speed)).toBe(fps);
  });

  it("replaces the rate the engine is told", () => {
    const options = engineOptions(settings({ target: "60" }), 30, 60, { num: 240, den: 1 });
    expect(JSON.parse(options.smooth).rate).toEqual({ num: 240, den: 1, abs: true });
  });
});

describe("the player's picker", () => {
  it("switches between the algorithms and keeps the method", () => {
    const picked = withMethod(DEFAULT_INTERPOLATION, 23);
    for (const choice of ["search", "nvof", "lsfg", "rife", "ema"] as const) {
      expect(algorithmOf(withAlgorithm(picked, choice))).toBe(choice);
      expect(methodOf(withAlgorithm(picked, choice))).toBe(23);
    }
  });
});
