import { describe, expect, it } from "vitest";
import { thumbsAhead } from "./drive-ahead";
import type { GridRow } from "./library";

// Ten rows of two tiles, each row 100 high, with a month title above the first.
const rows: GridRow[] = [
  { type: "month", key: "m", title: "May", count: 20, posts: 20 },
  ...Array.from({ length: 10 }, (_, row): GridRow => ({
    type: "tiles",
    key: `r${row}`,
    tiles: [0, 1].map((column) => ({ tile: { name: `${row}-${column}` } as never, index: row * 2 + column })),
  })),
];
const tops = [0, 30, ...Array.from({ length: 9 }, (_, row) => 130 + row * 100)];
const uriOf = (tile: { name: string }) => tile.name;
const at = (from: number, direction: -1 | 1, whole = false, limit = 100) =>
  thumbsAhead({ rows, tops, from, height: 200, direction, screens: 1, whole, limit }, uriOf as never);

describe("thumbsAhead", () => {
  it("takes what is on screen, then a screen ahead, then a screen back", () => {
    // Rows 3 and 4 fill the screen (330 to 530).
    expect(at(330, 1)).toEqual(["3-0", "3-1", "4-0", "4-1", "5-0", "5-1", "6-0", "6-1", "2-0", "2-1", "1-0", "1-1"]);
  });

  it("looks the other way when the grid goes up", () => {
    const up = at(330, -1);
    expect(up).toEqual(["3-0", "3-1", "4-0", "4-1", "2-0", "2-1", "1-0", "1-1", "5-0", "5-1", "6-0", "6-1"]);
  });

  it("adds the rest of the album, nearest first, only when asked, and stops at the limit", () => {
    expect(at(330, 1)).not.toContain("9-0");
    const all = at(330, 1, true);
    expect(all).toHaveLength(20);
    expect(all.slice(-2)).toEqual(["9-0", "9-1"]);
    expect(at(330, 1, true, 5)).toHaveLength(5);
  });

  it("leaves out tiles with nothing to fetch", () => {
    const some = thumbsAhead({ rows, tops, from: 0, height: 200, direction: 1, screens: 1, whole: false, limit: 100 }, ((tile: { name: string }) =>
      tile.name.endsWith("-1") ? null : tile.name) as never);
    expect(some.every((uri) => uri.endsWith("-0"))).toBe(true);
  });
});
