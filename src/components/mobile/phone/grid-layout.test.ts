import { describe, expect, it } from "vitest";
import type { GridSection, GridTile } from "@/components/gallery/sections";
import {
  GRID_GAP,
  layoutSquares,
  pinchedColumns,
  rowsHeight,
  SECTION_HEADER_HEIGHT,
  squareTileAt,
} from "@/components/mobile/phone/grid-layout";

function section(id: string, count: number): GridSection {
  const tiles: GridTile[] = Array.from({ length: count }, (_, index) => ({
    account: "a",
    post: { key: `${id}-${index}`, items: [], postedAt: 0 },
  }));
  return { id, title: id, tiles };
}

// 3 across 304 px with 2 px gaps: 100 px tiles.
const layout = layoutSquares([section("first", 4), section("second", 2)], 304, 3);
const secondBodyTop = SECTION_HEADER_HEIGHT * 2 + rowsHeight(2, 100);

describe("layoutSquares", () => {
  it("sizes square tiles to the width and stacks the sections", () => {
    expect(layout.size).toBe(100);
    expect(layout.blocks.map(({ first, bodyTop, rows }) => ({ first, bodyTop, rows }))).toEqual([
      { first: 0, bodyTop: SECTION_HEADER_HEIGHT, rows: 2 },
      { first: 4, bodyTop: secondBodyTop, rows: 1 },
    ]);
  });

  it("has no height for no rows", () => {
    expect(rowsHeight(0, 100)).toBe(0);
    expect(rowsHeight(2, 100)).toBe(200 + GRID_GAP);
  });
});

describe("squareTileAt", () => {
  it("finds the tile under a point", () => {
    expect(squareTileAt(layout, 10, SECTION_HEADER_HEIGHT + 10)).toBe(0);
    expect(squareTileAt(layout, 250, SECTION_HEADER_HEIGHT + 10)).toBe(2);
    expect(squareTileAt(layout, 150, secondBodyTop + 50)).toBe(5);
  });

  it("clamps to the nearest tile so a drag never drops out", () => {
    expect(squareTileAt(layout, -40, -40)).toBe(0);
    // Past the single tile of the first section's last row.
    expect(squareTileAt(layout, 300, SECTION_HEADER_HEIGHT + 150)).toBe(3);
    expect(squareTileAt(layout, 900, 9000)).toBe(5);
  });

  it("answers nothing before the width is known or with no sections", () => {
    expect(squareTileAt(layoutSquares([section("first", 4)], 0, 3), 1, 1)).toBeNull();
    expect(squareTileAt(layoutSquares([], 304, 3), 1, 1)).toBeNull();
  });
});

describe("pinchedColumns", () => {
  it("steps through 2, 3 and 5 columns and stops at the ends", () => {
    expect(pinchedColumns(3, 1.5)).toBe(2);
    expect(pinchedColumns(3, 0.5)).toBe(5);
    expect(pinchedColumns(2, 1.5)).toBe(2);
    expect(pinchedColumns(5, 0.5)).toBe(5);
    expect(pinchedColumns(5, 1.5)).toBe(3);
  });
});
