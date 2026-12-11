import { describe, expect, it } from "vitest";
import { glassMaterial, glassStyleOf, parseGlassSettings, STANDARD_GLASS } from "./glass-settings";

describe("parseGlassSettings", () => {
  it("is the standard glass when nothing usable was saved", () => {
    expect(parseGlassSettings(null)).toEqual(STANDARD_GLASS);
    expect(parseGlassSettings("{nonsense")).toEqual(STANDARD_GLASS);
    expect(parseGlassSettings("null")).toEqual(STANDARD_GLASS);
  });

  it("starts from the PC's standard glass", () => {
    expect(STANDARD_GLASS).toMatchObject({
      transparency: 50,
      blur: 0,
      bend: 100,
      bendStyle: "rim",
      fringe: 0,
      magnify: 0,
      saturation: 100,
      shine: 100,
      shadow: 100,
      tint: null,
      pointerLight: true,
      stretch: true,
      tabColor: null,
      shrinkTabs: true,
    });
    expect(glassStyleOf(STANDARD_GLASS)).toBe("standard");
  });

  it("replaces a value it can't use and keeps the rest", () => {
    expect(parseGlassSettings(JSON.stringify({ bendStyle: "wavy", blur: 500, tint: "#ff375f", stretch: false }))).toEqual({
      ...STANDARD_GLASS,
      tint: "#ff375f",
      stretch: false,
    });
  });

  it("reads what the app saved before it had the PC's settings", () => {
    const old = { style: "frosted", tint: "#ff375f", strength: 40, touch: true, tabColor: "#30d158", shrinkTabs: false };
    expect(parseGlassSettings(JSON.stringify(old))).toEqual({
      ...STANDARD_GLASS,
      transparency: 35,
      blur: 12,
      tint: "#ff375f",
      tabColor: "#30d158",
      shrinkTabs: false,
    });
    expect(glassStyleOf(parseGlassSettings(JSON.stringify({ style: "clear" })))).toBe("clear");
  });

  it("keeps the sliders over an old style name", () => {
    expect(parseGlassSettings(JSON.stringify({ style: "frosted", transparency: 70 })).transparency).toBe(70);
  });
});

describe("glassMaterial", () => {
  it("makes controls, media glass and surfaces", () => {
    expect(glassMaterial(STANDARD_GLASS, "control").variant).toBe("regular");
    expect(glassMaterial(STANDARD_GLASS, "media").variant).toBe("clear");
    expect(glassMaterial(STANDARD_GLASS, "surface").variant).toBe("frosted");
  });

  it("passes every slider on", () => {
    const changed = { ...STANDARD_GLASS, transparency: 80, blur: 6, bend: 150, bendStyle: "bezel" as const, fringe: 20, magnify: 30, saturation: 120, shine: 40, shadow: 0 };
    expect(glassMaterial(changed, "control")).toMatchObject({
      transparency: 80,
      blur: 6,
      bend: 150,
      bendStyle: "bezel",
      fringe: 20,
      magnify: 30,
      saturation: 120,
      shine: 40,
      shadowStrength: 0,
    });
  });

  it("tints everything but glass over media", () => {
    const tinted = { ...STANDARD_GLASS, tint: "#ff375f" };
    expect(glassMaterial(tinted, "control").tint).toBe("#ff375f");
    expect(glassMaterial(tinted, "media").tint).toBeNull();
  });
});
