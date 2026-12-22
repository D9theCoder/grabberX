import { describe, expect, it } from "vitest";
import { sectionsNow } from "./settings";

const TABS = [{ id: "general" }, { id: "downloads" }, { id: "storage" }] as const;
const now = (chosen: "general" | "downloads" | "storage", away: boolean) => sectionsNow<{ id: "general" | "downloads" | "storage" }>(TABS, chosen, away);

describe("sectionsNow", () => {
  it("leaves out the section of nothing but the PC's settings while the PC is away", () => {
    expect(now("storage", true)).toEqual({ tabs: [{ id: "general" }, { id: "storage" }], current: "storage" });
    expect(now("storage", false).tabs).toHaveLength(3);
  });

  it("shows the first section when the one in front goes, and it again once the PC is back", () => {
    expect(now("downloads", true).current).toBe("general");
    expect(now("downloads", false).current).toBe("downloads");
  });
});
