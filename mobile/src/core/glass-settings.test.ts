import { describe, expect, it } from "vitest";
import { glassMaterial, parseGlassSettings, STANDARD_GLASS } from "./glass-settings";

describe("parseGlassSettings", () => {
  it("is the standard glass when nothing usable was saved", () => {
    expect(parseGlassSettings(null)).toEqual(STANDARD_GLASS);
    expect(parseGlassSettings("{nonsense")).toEqual(STANDARD_GLASS);
    expect(parseGlassSettings("null")).toEqual(STANDARD_GLASS);
  });

  it("replaces a value it can't use and keeps the rest", () => {
    expect(parseGlassSettings(JSON.stringify({ style: "wavy", strength: 500, tint: "#ff375f", touch: true }))).toEqual({
      ...STANDARD_GLASS,
      tint: "#ff375f",
      touch: true,
    });
  });
});

describe("glassMaterial", () => {
  it("is frosted on controls and clear over photos by default", () => {
    expect(glassMaterial(STANDARD_GLASS, false)).toEqual({ variant: "regular", colorScheme: "auto", tint: undefined });
    expect(glassMaterial(STANDARD_GLASS, true)).toEqual({ variant: "clear", colorScheme: "dark", tint: undefined });
  });

  it("uses one kind everywhere when asked", () => {
    expect(glassMaterial({ ...STANDARD_GLASS, style: "clear" }, false).variant).toBe("clear");
    expect(glassMaterial({ ...STANDARD_GLASS, style: "frosted" }, true).variant).toBe("regular");
  });

  it("lays the tint at its strength", () => {
    expect(glassMaterial({ ...STANDARD_GLASS, tint: "#ff375f", strength: 40 }, false).tint).toBe("#ff375f66");
  });
});
