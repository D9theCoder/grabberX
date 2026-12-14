import { describe, expect, it } from "vitest";
import { heldShift } from "./layout";
import type { Row } from "./layout";

/** Two tiles a row, 100 px rows. */
function grid(ids: string[]): { rows: Row[]; ids: string[] } {
  const rows: Row[] = [];
  for (let start = 0; start < ids.length; start += 2) {
    rows.push({ start, end: Math.min(ids.length, start + 2), height: 100, widths: [100, 100], top: rows.length * 100 });
  }
  return { rows, ids };
}

describe("heldShift", () => {
  const before = grid(["c", "d", "e", "f"]);

  it("follows the first post on screen when files arrive above it", () => {
    expect(heldShift(before, grid(["a", "b", "c", "d", "e", "f"]), 150)).toBe(100);
  });

  it("holds the next post that stayed when the first one is gone", () => {
    expect(heldShift(before, grid(["c", "d", "f"]), 150)).toBe(0);
    expect(heldShift(before, grid(["f"]), 150)).toBe(-100);
  });

  it("does nothing when no post on screen stayed", () => {
    expect(heldShift(before, grid(["x", "y"]), 150)).toBe(0);
  });
});
