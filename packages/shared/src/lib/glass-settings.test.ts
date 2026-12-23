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
});

describe("tuneGlass", () => {
  it("blurs and bends in the chosen shape, but leaves painted glass without a view through it", () => {
    expect(tuned({ blur: 5 }).refraction!.blur).toBe(8);
    expect(tuned({ blur: 5 }).blob!.material!.blur).toBe(13);

    expect(tuned({ bend: 0 }).refraction!.refract).toBe(0);
    expect(tuned({ bendStyle: "radial" }).refraction!.radial).toBeGreaterThan(0);
    expect(tuned({ bendStyle: "bezel" }).refraction!.bezel).toMatchObject({ depth: 16, bend: 24 });

    const painted: GlassFrame = { hx: 40, hy: 20, shadow: 0.1, cursorLight: true };
    expect(tuneGlass(painted, { ...STANDARD_GLASS, blur: 5 }).refraction).toBeUndefined();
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
