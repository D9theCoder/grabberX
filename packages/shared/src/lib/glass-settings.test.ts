import { describe, expect, it } from "vitest";
import { GLASS_STYLES, glassStyleOf, parseGlassSettings, STANDARD_GLASS, tuneGlass } from "./glass-settings";
import type { GlassFrame, GlassSettings } from "./glass-settings";

const frame: GlassFrame = {
  hx: 40,
  hy: 20,
  shadow: 0.1,
  cursorLight: true,
  refraction: { refract: 40, magnify: 0, dispersion: 0.12, frost: 0.6, blur: 3 },
  blob: { material: { frost: 0.8, blur: 8 } },
};
const tuned = (patch: Partial<GlassSettings>) => tuneGlass(frame, { ...STANDARD_GLASS, ...patch });

describe("parseGlassSettings", () => {
  it.each([undefined, "", "{nonsense", "null"])("is the standard glass for %j", (saved) => {
    expect(parseGlassSettings(saved)).toEqual(STANDARD_GLASS);
  });

  it("reads a saved choice, encoded or not", () => {
    const saved = JSON.stringify({ blur: 7, tint: "#ff375f" });
    for (const text of [saved, encodeURIComponent(saved)]) {
      expect(parseGlassSettings(text)).toEqual({ ...STANDARD_GLASS, blur: 7, tint: "#ff375f" });
    }
  });

  it("replaces a value it can't use and keeps the rest", () => {
    expect(parseGlassSettings(JSON.stringify({ blur: 900, tint: "url(x)", merge: false, highRefresh: true }))).toEqual({
      ...STANDARD_GLASS,
      merge: false,
      highRefresh: true,
    });
    expect(STANDARD_GLASS.highRefresh).toBe(false);
  });
});

describe("tuneGlass", () => {
  it("leaves the glass as the kit made it at the standard settings", () => {
    const standard = tuned({});
    expect(standard.shadow).toBe(frame.shadow);
    expect(standard.refraction).toMatchObject(frame.refraction!);
    expect(standard.refraction!.radial).toBeUndefined();
    expect(standard.refraction!.bezel).toBeUndefined();
    expect(standard.blob!.material).toMatchObject(frame.blob!.material!);
  });

  it("goes from solid to clear with the transparency", () => {
    expect(tuned({ transparency: 0 }).refraction!.frost).toBe(1);
    expect(tuned({ transparency: 100 }).refraction!.frost).toBe(0);
    expect(tuned({ transparency: 100 }).blob!.material!.frost).toBe(0);
  });

  it("adds blur to the glass and to a menu's panel", () => {
    expect(tuned({ blur: 5 }).refraction!.blur).toBe(8);
    expect(tuned({ blur: 5 }).blob!.material!.blur).toBe(13);
  });

  it("bends in the chosen shape", () => {
    expect(tuned({ bend: 0 }).refraction!.refract).toBe(0);
    expect(tuned({ bendStyle: "radial" }).refraction!.radial).toBeGreaterThan(0);
    expect(tuned({ bendStyle: "bezel" }).refraction!.bezel).toMatchObject({ depth: 16, bend: 24 });
  });

  it("leaves painted glass without a view through it", () => {
    const painted: GlassFrame = { hx: 40, hy: 20, shadow: 0.1, cursorLight: true };
    expect(tuneGlass(painted, { ...STANDARD_GLASS, blur: 5 }).refraction).toBeUndefined();
  });

  it("does not change the frame it was given", () => {
    const before = structuredClone(frame);
    tuned({ blur: 9, transparency: 10, shadow: 0 });
    expect(frame).toEqual(before);
  });
});

describe("glassStyleOf", () => {
  it("names the shortcut the settings amount to", () => {
    expect(glassStyleOf(STANDARD_GLASS)).toBe("standard");
    for (const { value, transparency, blur } of GLASS_STYLES) {
      expect(glassStyleOf({ ...STANDARD_GLASS, transparency, blur })).toBe(value);
    }
    expect(glassStyleOf({ ...STANDARD_GLASS, blur: 3 })).toBe("");
  });
});
