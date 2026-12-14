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
} from "@/lib/interpolation";

const settings = (patch: object) => interpolationSettingsSchema.parse(patch);
const parsed = (patch: object, fps = 30) => {
  const options = engineOptions(settings(patch), fps);
  return { super: JSON.parse(options.super), analyse: JSON.parse(options.analyse), smooth: JSON.parse(options.smooth), halfSearch: options.halfSearch };
};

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
    const options = engineOptions(settings({ target: "screen" }), 30, 165);
    expect(JSON.parse(options.smooth).rate).toEqual({ num: 165, den: 1, abs: true });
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
  const phone = (patch: object) => {
    const options = engineOptions(settings(patch), 30, 60, undefined, "phone");
    return { analyse: JSON.parse(options.analyse), smooth: JSON.parse(options.smooth), halfSearch: options.halfSearch };
  };

  it("never lifts overlays, which reads further ahead than a phone holds", () => {
    for (const preset of ["fast", "balanced", "best"] as const) {
      for (const halfSearch of [true, false]) expect(phone({ preset, halfSearch }).smooth.mask).toBeUndefined();
    }
  });

  it("takes small blocks only while it searches at half size", () => {
    expect(phone({ preset: "best" })).toMatchObject({ analyse: { block: { w: 8, h: 8 }, fast: 1 }, halfSearch: true });
    expect(phone({ preset: "best", halfSearch: false })).toMatchObject({ analyse: { block: { w: 16, h: 16 } }, halfSearch: false });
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
  it("scales a larger video down, keeping its shape", () => {
    expect(workingSize("1080", 2160, 3840)).toEqual({ width: 1080, height: 1920, scaled: true });
    expect(workingSize("1080", 3840, 1600)).toEqual({ width: 1920, height: 800, scaled: true });
    expect(workingSize("1080", 2160, 2160)).toEqual({ width: 1080, height: 1080, scaled: true });
    expect(workingSize("1440", 2160, 3840)).toEqual({ width: 1440, height: 2560, scaled: true });
  });

  it("never scales up and keeps both sides even", () => {
    expect(workingSize("1080", 721, 481)).toEqual({ width: 720, height: 480, scaled: false });
    expect(workingSize("full", 2160, 3840)).toEqual({ width: 2160, height: 3840, scaled: false });
    expect(settings({}).size).toBe("1080");
  });
});

describe("matching the playback speed", () => {
  it("asks for as many frames a second on screen as at 1×", () => {
    expect(speedFps(settings({ target: "120" }), 30, 60, 0.5)).toBe(240);
    expect(speedFps(settings({ target: "120" }), 30, 60, 2)).toBe(60);
    expect(speedFps(settings({ target: "screen" }), 30, 165, 0.75)).toBe(220);
    expect(speedFps(settings({ target: "x2" }), 30, 60, 0.25)).toBe(240);
  });

  it("stops at the most that was tried, and asks for nothing the video already has", () => {
    expect(speedFps(settings({ target: "120" }), 30, 60, 0.1)).toBe(600);
    expect(speedFps(settings({ target: "60" }), 30, 60, 2)).toBeNull();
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

  it("defaults phones to half-size motion search for every preset unless overridden", () => {
    for (const preset of ["fast", "balanced", "best"] as const) {
      expect(phoneHalfSearch(settings({ preset }))).toBe(true);
      expect(phoneHalfSearch(settings({ preset, halfSearch: false }))).toBe(false);
    }
  });
});
