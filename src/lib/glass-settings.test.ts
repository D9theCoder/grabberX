import { describe, expect, it } from "vitest";
import { GLASS_STYLES, glassStyleOf, parseGlassSettings, STANDARD_GLASS, tuneGlass } from "./glass-settings";
import type { GlassFrame } from "./glass-settings";

const frame: GlassFrame = {
  hx: 40,
  hy: 20,
  shadow: 0.1,
  cursorLight: true,
  refraction: { refract: 40, magnify: 0, dispersion: 0.12, frost: 0.6, blur: 3 },
  blob: { material: { frost: 0.8, blur: 8 } },
};

describe("parseGlassSettings", () => {
  it("is the standard glass when nothing usable was saved", () => {
    expect(parseGlassSettings(undefined)).toEqual(STANDARD_GLASS);
    expect(parseGlassSettings("")).toEqual(STANDARD_GLASS);
    expect(parseGlassSettings("{nonsense")).toEqual(STANDARD_GLASS);
    expect(parseGlassSettings("null")).toEqual(STANDARD_GLASS);
  });

  it("reads a saved choice, encoded or not", () => {
    const saved = JSON.stringify({ blur: 7, tint: "#ff375f" });
    expect(parseGlassSettings(saved)).toEqual({ ...STANDARD_GLASS, blur: 7, tint: "#ff375f" });
    expect(parseGlassSettings(encodeURIComponent(saved))).toEqual({ ...STANDARD_GLASS, blur: 7, tint: "#ff375f" });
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
    const tuned = tuneGlass(frame, STANDARD_GLASS);
    expect(tuned.shadow).toBe(frame.shadow);
    expect(tuned.refraction).toMatchObject(frame.refraction!);
    expect(tuned.refraction!.radial).toBeUndefined();
    expect(tuned.refraction!.bezel).toBeUndefined();
    expect(tuned.blob!.material).toMatchObject(frame.blob!.material!);
  });

  it("goes from solid to clear with the transparency", () => {
    expect(tuneGlass(frame, { ...STANDARD_GLASS, transparency: 0 }).refraction!.frost).toBe(1);
    expect(tuneGlass(frame, { ...STANDARD_GLASS, transparency: 100 }).refraction!.frost).toBe(0);
    expect(tuneGlass(frame, { ...STANDARD_GLASS, transparency: 100 }).blob!.material!.frost).toBe(0);
  });

  it("adds blur to the glass and to a menu's panel", () => {
    const tuned = tuneGlass(frame, { ...STANDARD_GLASS, blur: 5 });
    expect(tuned.refraction!.blur).toBe(8);
    expect(tuned.blob!.material!.blur).toBe(13);
  });

  it("bends in the chosen shape", () => {
    expect(tuneGlass(frame, { ...STANDARD_GLASS, bend: 0 }).refraction!.refract).toBe(0);
    expect(tuneGlass(frame, { ...STANDARD_GLASS, bendStyle: "radial" }).refraction!.radial).toBeGreaterThan(0);
    expect(tuneGlass(frame, { ...STANDARD_GLASS, bendStyle: "bezel" }).refraction!.bezel).toMatchObject({ depth: 16, bend: 24 });
  });

  it("leaves painted glass without a view through it", () => {
    const painted: GlassFrame = { hx: 40, hy: 20, shadow: 0.1, cursorLight: true };
    expect(tuneGlass(painted, { ...STANDARD_GLASS, blur: 5 }).refraction).toBeUndefined();
  });

  it("does not change the frame it was given", () => {
    const before = structuredClone(frame);
    tuneGlass(frame, { ...STANDARD_GLASS, blur: 9, transparency: 10, shadow: 0 });
    expect(frame).toEqual(before);
  });
});

describe("glassStyleOf", () => {
  it("names the shortcut the settings amount to", () => {
    expect(glassStyleOf(STANDARD_GLASS)).toBe("standard");
    for (const style of GLASS_STYLES) {
      expect(glassStyleOf({ ...STANDARD_GLASS, transparency: style.transparency, blur: style.blur })).toBe(style.value);
    }
    expect(glassStyleOf({ ...STANDARD_GLASS, blur: 3 })).toBe("");
  });
});
