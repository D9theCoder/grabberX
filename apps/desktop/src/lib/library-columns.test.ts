import { describe, expect, it } from "vitest";
import { libraryColumnsTemplate, parseLibraryColumns, stepLibraryColumns } from "@/lib/library-columns";

describe("stepLibraryColumns", () => {
  it("steps two at a time between two and six", () => {
    expect(stepLibraryColumns("2", 2, 1)).toBe("4");
    expect(stepLibraryColumns("4", 4, 1)).toBe("6");
    expect(stepLibraryColumns("6", 6, 1)).toBe("6");
    expect(stepLibraryColumns("6", 6, -1)).toBe("4");
    expect(stepLibraryColumns("2", 2, -1)).toBe("2");
  });

  it("leaves Fit window for the nearest count the way the zoom goes", () => {
    expect(stepLibraryColumns("auto", 5, 1)).toBe("6");
    expect(stepLibraryColumns("auto", 5, -1)).toBe("4");
    expect(stepLibraryColumns("auto", 3, -1)).toBe("2");
    expect(stepLibraryColumns("auto", 4, 1)).toBe("6");
  });

  it("stays on Fit window when no fixed count goes further", () => {
    expect(stepLibraryColumns("auto", 8, 1)).toBe("auto");
    expect(stepLibraryColumns("auto", 2, -1)).toBe("auto");
  });
});

describe("parseLibraryColumns", () => {
  it("falls back to Fit window", () => {
    expect(parseLibraryColumns("4")).toBe("4");
    expect(parseLibraryColumns(4)).toBe("auto");
    expect(parseLibraryColumns(undefined)).toBe("auto");
  });
});

describe("libraryColumnsTemplate", () => {
  it("is fixed for a count and left to the class for Fit window", () => {
    expect(libraryColumnsTemplate("6")).toBe("repeat(6, minmax(0, 1fr))");
    expect(libraryColumnsTemplate("auto")).toBeUndefined();
  });
});
