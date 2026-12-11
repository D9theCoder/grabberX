import { describe, expect, it } from "vitest";
import type { GridTile } from "@/components/gallery/sections";
import type { GridRow } from "./library";
import { beginSweep, monthAt, rowTops, sweepTo, tileAt } from "./selection";

const tile = (n: number, parts = 1): GridTile => ({
  account: "a",
  post: {
    key: `${n}`,
    items: Array.from({ length: parts }, (_, i) => ({ path: `${n}_${i}.jpg`, name: `${n}_${i}.jpg`, size: 1, mtimeMs: 0, addedAt: 0, kind: "image" as const })),
  } as GridTile["post"],
});
const tiles = [tile(0), tile(1), tile(2, 2), tile(3), tile(4), tile(5)];
const row = (...indexes: number[]): GridRow => ({ type: "tiles", key: `${indexes}`, tiles: indexes.map((index) => ({ index, tile: tiles[index]! })) });
const month = (key: string): GridRow => ({ type: "month", key, title: key, count: 0, posts: 0 });
// Month, tiles 0-2, tile 3, month, tiles 4-5.
const rows = [month("may"), row(0, 1, 2), row(3), month("april"), row(4, 5)];
const metrics = { columns: 3, tile: 100, gap: 2, monthHeight: 44 };
const tops = rowTops(rows, metrics);

describe("monthAt", () => {
  it("names the month whose title was last passed", () => {
    expect(monthAt(rows, [0, 3], tops, -1)).toBeNull();
    expect(monthAt(rows, [0, 3], tops, 0)).toBe("may");
    expect(monthAt(rows, [0, 3], tops, 247)).toBe("may");
    expect(monthAt(rows, [0, 3], tops, 248)).toBe("april");
    expect(monthAt(rows, [0, 3], tops, 5000)).toBe("april");
    expect(monthAt([], [], [], 100)).toBeNull();
  });
});

describe("tileAt", () => {
  it("finds the tile under a point", () => {
    expect(tops).toEqual([0, 44, 146, 248, 292]);
    expect(tileAt(rows, tops, metrics, 10, 50)).toBe(0);
    expect(tileAt(rows, tops, metrics, 250, 50)).toBe(2);
    expect(tileAt(rows, tops, metrics, 110, 300)).toBe(5);
  });

  it("keeps its place over a month title, an empty cell and past the ends", () => {
    expect(tileAt(rows, tops, metrics, 10, 10)).toBe(0);
    expect(tileAt(rows, tops, metrics, 10, 260)).toBe(3);
    expect(tileAt(rows, tops, metrics, 280, 160)).toBe(3);
    expect(tileAt(rows, tops, metrics, 280, 2000)).toBe(5);
    expect(tileAt([], [], metrics, 0, 0)).toBeNull();
  });
});

describe("a sweep", () => {
  it("selects every file of every tile in the range, both ways, and shrinks when the finger comes back", () => {
    const sweep = beginSweep(tiles, new Set(), false, 3);
    expect([...sweepTo(tiles, sweep, 1)].sort()).toEqual(["a/1_0.jpg", "a/2_0.jpg", "a/2_1.jpg", "a/3_0.jpg"]);
    expect([...sweepTo(tiles, sweep, 4)].sort()).toEqual(["a/3_0.jpg", "a/4_0.jpg"]);
  });

  it("takes tiles out when it starts on a selected one while selecting", () => {
    const selected = new Set(["a/0_0.jpg", "a/1_0.jpg", "a/5_0.jpg"]);
    const sweep = beginSweep(tiles, selected, true, 0);
    expect([...sweepTo(tiles, sweep, 1)]).toEqual(["a/5_0.jpg"]);
  });
});
