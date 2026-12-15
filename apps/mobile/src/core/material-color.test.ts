import { describe, expect, it } from "vitest";
import { BRAND_PALETTES, hexToLab, labToHex, materialScheme, palettesFromAndroid, rolesFromAndroid, tone, withAlpha } from "./material-color";
import type { Palettes, Tones } from "./material-color";

// material-color-utilities 0.3.0, SchemeTonalSpot from #0071e3 at contrast 0.
const LIGHT = {
  primary: "#425e91",
  onPrimary: "#ffffff",
  primaryContainer: "#d7e2ff",
  onPrimaryContainer: "#284677",
  secondaryContainer: "#dae2f9",
  onSecondaryContainer: "#3e4759",
  surface: "#f9f9ff",
  onSurface: "#1a1c20",
  onSurfaceVariant: "#44474e",
  outline: "#74777f",
  outlineVariant: "#c4c6d0",
  surfaceContainerLow: "#f3f3fa",
  surfaceContainer: "#ededf4",
  surfaceContainerHigh: "#e8e8ee",
  surfaceContainerHighest: "#e2e2e9",
  inverseSurface: "#2e3036",
  inverseOnSurface: "#f0f0f7",
  inversePrimary: "#abc7ff",
  error: "#ba1a1a",
  errorContainer: "#ffdad6",
  onErrorContainer: "#93000a",
};
const DARK = {
  primary: "#abc7ff",
  onPrimary: "#0c305f",
  primaryContainer: "#284677",
  onPrimaryContainer: "#d7e2ff",
  secondaryContainer: "#3e4759",
  onSecondaryContainer: "#dae2f9",
  surface: "#111318",
  onSurface: "#e2e2e9",
  onSurfaceVariant: "#c4c6d0",
  outline: "#8e9099",
  outlineVariant: "#44474e",
  surfaceContainerLow: "#1a1c20",
  surfaceContainer: "#1e2025",
  surfaceContainerHigh: "#282a2f",
  surfaceContainerHighest: "#33353a",
  inverseSurface: "#e2e2e9",
  inverseOnSurface: "#2e3036",
  inversePrimary: "#425e91",
  error: "#ffb4ab",
  errorContainer: "#93000a",
  onErrorContainer: "#ffdad6",
};

const ANDROID_TONES = [100, 99, 95, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0];
const only = (tones: Tones, keep: number[]): Tones => Object.fromEntries(keep.map((at) => [at, tones[at]]));

/** How far apart two colors are, as the largest difference of one channel. */
function apart(a: string, b: string): number {
  const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const [x, y] = [channels(a), channels(b)];
  return Math.max(...x.map((value, at) => Math.abs(value - y[at]!)));
}

describe("materialScheme", () => {
  it("gives Material's own roles when every tone is there", () => {
    expect(materialScheme(BRAND_PALETTES, false)).toMatchObject(LIGHT);
    expect(materialScheme(BRAND_PALETTES, true)).toMatchObject(DARK);
  });

  it("comes close to Material's surfaces from the thirteen shades Android gives", () => {
    const fromShades = Object.fromEntries(Object.entries(BRAND_PALETTES).map(([key, tones]) => [key, only(tones, ANDROID_TONES)])) as unknown as Palettes;
    for (const [dark, expected] of [
      [false, LIGHT],
      [true, DARK],
    ] as const) {
      const scheme = materialScheme(fromShades, dark);
      for (const [role, color] of Object.entries(expected)) {
        expect(apart(scheme[role as keyof typeof scheme], color), `${dark ? "dark" : "light"} ${role}`).toBeLessThanOrEqual(3);
      }
    }
  });
});

describe("tone", () => {
  it("keeps a palette's own tone", () => {
    expect(tone(BRAND_PALETTES.primary, 40)).toBe("#425e91");
  });

  it("never makes a tone from black or white, which carry no hue", () => {
    const missing = tone({ 0: "#000000", 50: "#5b77ab", 100: "#ffffff" }, 96);
    expect(hexToLab(missing)[2]).toBeLessThan(-1);
  });
});

describe("Lab", () => {
  it("goes there and back", () => {
    for (const hex of ["#425e91", "#ffffff", "#000000", "#ba1a1a", "#f3f3fa"]) expect(labToHex(hexToLab(hex))).toBe(hex);
  });
});

describe("palettesFromAndroid", () => {
  const all = Object.fromEntries(
    ["accent1", "accent2", "accent3", "neutral1", "neutral2"].flatMap((name) =>
      [0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map((shade) => [`${name}_${shade}`, "#ABCDEF"]),
    ),
  );

  it("reads Android's shades as tones", () => {
    const palettes = palettesFromAndroid({ ...all, accent1_600: "#425E91", accent1_0: "#FFFFFF" });
    expect(palettes?.primary[40]).toBe("#425e91");
    expect(palettes?.primary[100]).toBe("#ffffff");
    expect(palettes?.neutralVariant[50]).toBe("#abcdef");
  });

  it("gives nothing for a phone without them, or with only some", () => {
    expect(palettesFromAndroid(null)).toBeNull();
    expect(palettesFromAndroid({})).toBeNull();
    const partial = Object.fromEntries(Object.entries(all).filter(([name]) => !name.startsWith("neutral2")));
    expect(palettesFromAndroid(partial)).toBeNull();
  });
});

it("withAlpha", () => {
  expect(withAlpha("#425e91", 0.12)).toBe("#425e911f");
  expect(withAlpha("#425e91", 1)).toBe("#425e91ff");
});

describe("rolesFromAndroid", () => {
  it("reads Android 14's roles for the theme asked for, by their Android names", () => {
    const colors = {
      role_surface_container_high_light: "#ECE6F0",
      role_surface_container_high_dark: "#2b2930",
      role_on_surface_variant_light: "#49454f",
      role_primary_light: "not a color",
    };
    expect(rolesFromAndroid(colors, false)).toEqual({ surfaceContainerHigh: "#ece6f0", onSurfaceVariant: "#49454f" });
    expect(rolesFromAndroid(colors, true)).toEqual({ surfaceContainerHigh: "#2b2930" });
  });

  it("gives nothing before Android 14 or with no colors", () => {
    expect(rolesFromAndroid({ accent1_600: "#425e91" }, false)).toEqual({});
    expect(rolesFromAndroid(null, true)).toEqual({});
  });
});
