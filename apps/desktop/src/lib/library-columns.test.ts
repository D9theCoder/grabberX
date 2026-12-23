import { describe, expect, it } from "vitest";
import { libraryColumnsTemplate, parseLibraryColumns, stepLibraryColumns } from "@/lib/library-columns";

describe("stepLibraryColumns", () => {
  it("leave Fit window for the nearest count the way the zoom goes, and fall back to it", () => {
    expect(stepLibraryColumns("auto", 5, 1)).toBe("6");
    expect(stepLibraryColumns("auto", 5, -1)).toBe("4");
    expect(stepLibraryColumns("auto", 3, -1)).toBe("2");
    expect(stepLibraryColumns("auto", 4, 1)).toBe("6");

    expect(parseLibraryColumns("4")).toBe("4");
    expect(parseLibraryColumns(4)).toBe("auto");
    expect(parseLibraryColumns(undefined)).toBe("auto");

    expect(libraryColumnsTemplate("6")).toBe("repeat(6, minmax(0, 1fr))");
    expect(libraryColumnsTemplate("auto")).toBeUndefined();
  });
});
