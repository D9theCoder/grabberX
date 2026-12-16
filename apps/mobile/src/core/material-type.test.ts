import { describe, expect, it } from "vitest";
import { materialRole, materialText, ROLES } from "./material-type";

describe("materialRole", () => {
  it("draws each step of the phone's scale in the Material role it stands for", () => {
    expect(materialRole({ fontSize: 32, fontWeight: "700" })).toBe(ROLES.headlineMedium);
    expect(materialRole({ fontSize: 18, fontWeight: "600" })).toBe(ROLES.titleLarge);
    expect(materialRole({ fontSize: 16 })).toBe(ROLES.bodyLarge);
    expect(materialRole({ fontSize: 16, fontWeight: "600" })).toBe(ROLES.titleMedium);
    expect(materialRole({ fontSize: 15, fontWeight: "500" })).toBe(ROLES.labelLarge);
    expect(materialRole({ fontSize: 13 })).toBe(ROLES.bodyMedium);
    expect(materialRole({ fontSize: 12, fontWeight: "600" })).toBe(ROLES.labelMedium);
    expect(materialRole({ fontSize: 11, fontWeight: "500" })).toBe(ROLES.labelMedium);
    expect(materialRole({ fontSize: 9 })).toBe(ROLES.labelSmall);
  });

  it("keeps the role of text that is set in one", () => {
    for (const role of [ROLES.headlineMedium, ROLES.headlineSmall, ROLES.titleLarge, ROLES.bodyLarge, ROLES.labelLarge, ROLES.bodyMedium, ROLES.labelMedium, ROLES.bodySmall]) {
      expect(materialRole(role)).toBe(role);
    }
  });

  it("leaves text with no size of its own alone", () => {
    expect(materialRole({ fontWeight: "600" })).toBeNull();
    const style = { fontWeight: "600" };
    expect(materialText(style)).toBe(style);
  });

  it("never draws heavier than medium", () => {
    for (const fontSize of [32, 18, 16, 15, 13, 11]) {
      expect(["400", "500"]).toContain(materialRole({ fontSize, fontWeight: "700" })!.fontWeight);
    }
  });

  it("keeps what is not about size", () => {
    expect(materialText({ fontSize: 13, color: "#000", fontVariant: ["tabular-nums"] } as never)).toMatchObject({
      fontSize: 14,
      lineHeight: 20,
      color: "#000",
      fontVariant: ["tabular-nums"],
    });
  });
});
