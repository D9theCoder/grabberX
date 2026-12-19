// @ts-expect-error The app's TypeScript config has no Node types, and only this test reads a file.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GridSection } from "@grabberx/shared/gallery/sections";
import {
  atRest,
  between,
  GAP,
  gridOffsetOf,
  heldOffset,
  levelAt,
  listOffsetOf,
  maxOffset,
  MONTH_HEIGHT,
  morphScene,
  pinnedOffset,
  rowAt,
  rowsInSight,
  shapeOf,
  snapLevel,
  spotOf,
  tileSize,
} from "./grid-geometry";
import type { GridShape } from "./grid-geometry";
import { COLUMN_CHOICES } from "./library";

const WIDTH = 412;
const frame = { header: 140, height: 800, bottom: 96 };

/** Months of uneven length, so rows end short and month titles fall in different places at each column count. */
function sections(...counts: number[]): GridSection[] {
  let id = 0;
  return counts.map((count, month) => ({
    id: `month-${month}`,
    title: `Month ${month}`,
    tiles: Array.from({ length: count }, () => ({ account: "a", post: { key: `post-${id++}`, items: [{ path: `${id}.jpg` }] } })),
  })) as unknown as GridSection[];
}

const library = sections(1, 17, 4, 96, 2, 53, 7);
const shapes = COLUMN_CHOICES.map((columns) => shapeOf(library, columns, WIDTH));
const changes = shapes.flatMap((before) => shapes.filter((after) => after !== before).map((after) => ({ before, after })));

/** Every pixel of the screen below the title and above the room at the bottom has a row of the grid on it. */
function filled(shape: GridShape, offset: number) {
  const rows = rowsInSight(shape, offset, frame);
  if (rows.length === 0) return false;
  const first = shape.rows.indexOf(rows[0]!);
  const last = shape.rows.indexOf(rows.at(-1)!);
  const top = frame.header + shape.tops[first]! - offset;
  const end = frame.header + shape.tops[last]! + (rows.at(-1)!.type === "month" ? MONTH_HEIGHT : shape.size + GAP) - offset;
  return top <= Math.max(0, frame.header - offset) && end >= frame.height - frame.bottom;
}

const places = (shape: GridShape) => {
  const end = maxOffset(shape, frame);
  return [0, 1, frame.header, end / 3, end / 2, end - 300, end - 1, end].filter((offset) => offset >= 0);
};

describe("pinching never leaves the screen blank", () => {
  it.each(changes)("from $before.columns across to $after.columns, wherever the list is and wherever the fingers are", ({ before, after }) => {
    for (const offset of places(before)) {
      for (const y of [0, 200, 400, 600, 799]) {
        for (const x of [10, 206, 400]) {
          const next = pinnedOffset(before, after, offset, { x, y }, frame);
          expect(next).toBeGreaterThanOrEqual(0);
          expect(next).toBeLessThanOrEqual(maxOffset(after, frame));
          expect(filled(after, next), `${offset} -> ${next} at ${x},${y}`).toBe(true);
        }
      }
    }
  });

  it("stays in bounds through many quick pinches one after another", () => {
    let at = 0;
    let offset = maxOffset(shapes[0]!, frame);
    for (let step = 0; step < 40; step++) {
      const next = (at + (step % 3 === 0 ? 2 : 1)) % shapes.length;
      offset = pinnedOffset(shapes[at]!, shapes[next]!, offset, { x: 100, y: (step * 97) % frame.height }, frame);
      at = next;
      expect(filled(shapes[at]!, offset)).toBe(true);
    }
  });

  it("stays at the top of a library shorter than the screen", () => {
    const [wide, , narrow] = COLUMN_CHOICES.map((columns) => shapeOf(sections(2), columns, WIDTH));
    expect(pinnedOffset(wide!, narrow!, 0, { x: 50, y: 300 }, frame)).toBe(0);
    expect(pinnedOffset(narrow!, wide!, 0, { x: 50, y: 300 }, frame)).toBe(0);
  });

  // The list's own way of keeping its place ignores the scroll that follows a pinch and draws the wrong rows.
  it.each(["../app/(tabs)/(library)/account/[name].tsx", "../gallery/collection-screen.tsx"])("%s turns the list's own place keeping off", (path) => {
    expect(readFileSync(new URL(path, import.meta.url), "utf8")).toContain("maintainVisibleContentPosition={KEEPS_NO_PLACE}");
  });
});

describe("where the grid is in the window", () => {
  it("is against the left edge, even when measured while its screen slid in or sat behind another", () => {
    const rect = { left: 0, top: 88, width: WIDTH, height: 700 };
    expect(atRest({ ...rect, left: 300 })).toEqual(rect);
    expect(atRest({ ...rect, left: -124 })).toEqual(rect);
    expect(atRest(rect)).toEqual(rect);
  });
});

describe("where a pinch leaves the list", () => {
  it("keeps the picture under the fingers under them", () => {
    const [two, three, five] = shapes as [GridShape, GridShape, GridShape];
    for (const [before, after] of [
      [three, five],
      [three, two],
      [five, two],
    ] as const) {
      const index = 60;
      const was = spotOf(before, index)!;
      const offset = frame.header + was.top - 300;
      const at = { x: was.left + before.size / 2, y: 300 + before.size / 4 };
      const next = pinnedOffset(before, after, offset, at, frame);
      const is = spotOf(after, index)!;
      expect(frame.header + is.top + after.size / 4 - next).toBeCloseTo(at.y);
    }
  });

  it("leaves the title alone when the fingers are on it", () => {
    expect(pinnedOffset(shapes[1]!, shapes[2]!, 0, { x: 40, y: 60 }, frame)).toBe(0);
  });

  it("holds the first picture in sight when files arrive above it", () => {
    const before = shapeOf(library, 3, WIDTH);
    const arrived = sections(9).map((section) => ({
      ...section,
      id: "new",
      tiles: section.tiles.map((tile, i) => ({ ...tile, post: { ...tile.post, key: `new-${i}`, items: [{ ...tile.post.items[0]!, path: `new-${i}.jpg` }] } })),
    }));
    const grown = shapeOf([...arrived, ...library], 3, WIDTH);
    const offset = frame.header + spotOf(before, 40)!.top + 10;
    const held = heldOffset(before, grown, offset, frame);
    expect(held - offset).toBeCloseTo(MONTH_HEIGHT + 3 * (before.size + GAP));
    expect(heldOffset(before, grown, 0, frame)).toBe(0);
  });
});

describe("the pinch between column counts", () => {
  const sizes = COLUMN_CHOICES.map((columns) => tileSize(WIDTH, columns));

  it("is on a choice exactly when the tiles are that size, and moves without a step in between", () => {
    sizes.forEach((size, level) => expect(levelAt(sizes, size)).toBeCloseTo(level));
    let last = levelAt(sizes, sizes[0]! * 2);
    for (let size = sizes[0]! * 2; size > sizes.at(-1)! / 2; size -= 0.5) {
      const level = levelAt(sizes, size);
      expect(level - last).toBeGreaterThanOrEqual(0);
      expect(level - last).toBeLessThan(0.05);
      last = level;
    }
  });

  it("gives only a little past either end", () => {
    expect(levelAt(sizes, sizes[0]! * 10)).toBeGreaterThan(-0.3);
    expect(levelAt(sizes, sizes.at(-1)! / 10)).toBeLessThan(sizes.length - 0.7);
  });

  it("settles on the next choice once a quarter of the way there", () => {
    expect(snapLevel(1, 1.2, 3)).toBe(1);
    expect(snapLevel(1, 1.3, 3)).toBe(2);
    expect(snapLevel(1, 0.7, 3)).toBe(0);
    expect(snapLevel(0, 1.8, 3)).toBe(2);
    expect(snapLevel(2, 2.4, 3)).toBe(2);
    expect(snapLevel(0, -0.3, 3)).toBe(0);
  });

  it("starts and ends each tile exactly where the list has it", () => {
    const offsets = [4000, 0, 0];
    offsets[1] = pinnedOffset(shapes[0]!, shapes[1]!, offsets[0]!, { x: 200, y: 400 }, frame);
    offsets[2] = pinnedOffset(shapes[0]!, shapes[2]!, offsets[0]!, { x: 200, y: 400 }, frame);
    const { tiles, months } = morphScene(shapes, offsets, frame, [0, 1]);
    for (const entry of tiles) {
      const index = Number(entry.tile.post.key.slice(5));
      shapes.forEach((shape, level) => {
        const spot = spotOf(shape, index)!;
        expect(between(entry.x, level)).toBeCloseTo(spot.left);
        expect(between(entry.y, level)).toBeCloseTo(frame.header + spot.top - offsets[level]!);
      });
    }
    expect(months.every((month) => month.y.every(Number.isFinite))).toBe(true);
  });

  it("carries only the tiles that are on screen at one end or the other", () => {
    const huge = COLUMN_CHOICES.map((columns) => shapeOf(sections(5000), columns, WIDTH));
    const offsets = [20000, 0, 0];
    offsets[1] = pinnedOffset(huge[0]!, huge[1]!, offsets[0]!, { x: 200, y: 400 }, frame);
    offsets[2] = pinnedOffset(huge[0]!, huge[2]!, offsets[0]!, { x: 200, y: 400 }, frame);
    expect(morphScene(huge, offsets, frame, [0, 1]).tiles.length).toBeLessThan(40);
    expect(morphScene(huge, offsets, frame, [0, 1, 2]).tiles.length).toBeLessThan(90);
  });
});

/**
 * A list made fresh partway down `shape`, at row `start`, as after a change of the column count. It has drawn nothing
 * above that row, so it counts every month title up there at its guess of 200 rather than 44. Gives where the list puts
 * each row's first edge, in its own scroll distance (the title above the grid included).
 */
function freshList(shape: GridShape, start: number): number[] {
  const tops: number[] = [];
  let top = frame.header;
  shape.rows.forEach((row, at) => {
    tops.push(top);
    top += row.type === "month" ? (at < start ? 200 : MONTH_HEIGHT) : shape.size + GAP;
  });
  return tops;
}

describe("the grid and the list agree on where a tile is after a change of the column count", () => {
  const shape = shapes[1]!;
  // Well down, below several month titles, so the list's guesses for them add up.
  const start = shape.rows.findIndex((row, at) => at > 40 && row.type === "tiles");
  const listTops = freshList(shape, start);
  const listOffset = listTops[start]! + 30;
  const shown = (offset: number) => shape.rows.map((_, at) => at).filter((at) => listTops[at]! - offset < frame.height && listTops[at]! >= offset);

  it("starts below month titles the list has only guessed at", () => {
    expect(shape.rows.slice(0, start).filter((row) => row.type === "month").length).toBeGreaterThan(2);
  });

  it("puts every tile on screen where the list draws it, whichever row on screen it is measured from", () => {
    const rows = shown(listOffset);
    expect(rows.length).toBeGreaterThan(3);
    for (const from of rows) {
      const offset = gridOffsetOf(shape, frame.header, listOffset, { row: from, top: listTops[from]! });
      for (const at of rows) expect(frame.header + shape.tops[at]! - offset).toBeCloseTo(listTops[at]! - listOffset);
    }
  });

  it("was off by the list's guesses when its distance was taken as the grid's", () => {
    const wrong = frame.header + shape.tops[start]! - listOffset;
    expect(Math.abs(wrong - (listTops[start]! - listOffset))).toBeGreaterThan(300);
  });

  it("sends the list to the same rows the grid asks for", () => {
    const listTopOf = (row: number) => listTops[row] ?? null;
    for (const at of [start, start + 3, start + 20]) {
      const wanted = frame.header + shape.tops[at]! + 17;
      const sent = listOffsetOf(shape, frame.header, wanted, listTopOf);
      expect(sent).toBeCloseTo(listTops[at]! + 17);
      expect(gridOffsetOf(shape, frame.header, sent, { row: at, top: listTops[at]! })).toBeCloseTo(wanted);
      expect(rowAt(shape, wanted - frame.header)).toBe(at);
    }
  });

  it("leaves the distance as it is when the list can't say where its rows are", () => {
    expect(gridOffsetOf(shape, frame.header, 1234, null)).toBe(1234);
    expect(listOffsetOf(shape, frame.header, 1234, () => null)).toBe(1234);
  });
});
