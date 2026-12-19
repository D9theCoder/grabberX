/**
 * Where everything in a photo grid is, at any number of columns: what a pinch moves between, and where the list has
 * to be scrolled afterwards. No views, so it can be tested without a phone.
 */
import type { GridSection, GridTile } from "@grabberx/shared/gallery/sections";
import { clamp, rubberBand } from "@grabberx/shared/lib/motion-core";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { gridRows } from "./library";
import type { GridRow } from "./library";
import { rowTops, tileAt } from "./selection";

export const GAP = 2;
export const MONTH_HEIGHT = 44;

export const tileSize = (width: number, columns: number) => (width - GAP * (columns - 1)) / columns;

export const metricsOf = (columns: number, size: number) => ({ columns, tile: size, gap: GAP, monthHeight: MONTH_HEIGHT });

export interface GridShape {
  columns: number;
  size: number;
  rows: GridRow[];
  rowOfTile: number[];
  tops: number[];
}

/** The list around the grid: the title above the first row, the room under the last, and how tall it is on screen. */
export interface GridFrame {
  header: number;
  height: number;
  bottom: number;
}

export function shapeOf(sections: readonly GridSection[], columns: number, width: number): GridShape {
  const size = tileSize(width, columns);
  const { rows, rowOfTile } = gridRows(sections, columns);
  return { columns, size, rows, rowOfTile, tops: rowTops(rows, metricsOf(columns, size)) };
}

/**
 * Where a grid measured at `rect` in the window is once its screen has come to rest. A grid spans the screen, so any
 * other left edge is that of a screen on its way in, or pushed aside under another, and a picture aimed at it would
 * land beside its tile.
 */
export const atRest = (rect: Rect): Rect => ({ ...rect, left: 0 });

/** Where a tile is inside the grid, measured from its first row. */
export function spotOf({ rows, rowOfTile, tops, size }: GridShape, index: number): { left: number; top: number; tile: GridTile } | null {
  const at = rowOfTile[index];
  const row = at === undefined ? undefined : rows[at];
  if (at === undefined || row?.type !== "tiles") return null;
  const column = row.tiles.findIndex((entry) => entry.index === index);
  if (column < 0) return null;
  return { left: column * (size + GAP), top: tops[at]!, tile: row.tiles[column]!.tile };
}

const heightOf = (shape: GridShape, row: GridRow) => (row.type === "month" ? MONTH_HEIGHT : shape.size + GAP);

/** The row at `y`, measured from the first row; the first or last when `y` is outside them. */
export function rowAt({ tops }: GridShape, y: number): number {
  let low = 0;
  let high = tops.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (tops[middle]! <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * A row as the list itself has it: `top` is where the list puts its first edge, in the list's own scroll distance.
 *
 * The list learns how tall a row is only by drawing it, and until then guesses: a month title it hasn't drawn counts
 * as 200 high rather than 44. A list made fresh partway down, as after every change of the column count, has drawn
 * none of the rows above where it starts, so its distances and the grid's differ there by however much those guesses
 * are off. Where rows are on screen the two agree about every row but one fixed amount.
 */
export interface ListRow {
  row: number;
  top: number;
}

/** The distance in the grid's own measure for `listOffset`, the list's, given a row the list has drawn (`at`). */
export function gridOffsetOf(shape: GridShape, header: number, listOffset: number, at: ListRow | null): number {
  const top = at ? shape.tops[at.row] : undefined;
  if (!at || top === undefined) return listOffset;
  return header + top + (listOffset - at.top);
}

/**
 * The list's distance for `offset`, the grid's, given how the list has the row there (`listTopOf`, null when it can't
 * say). Measured from that very row, so it lands on the same picture whatever the list guessed above it.
 */
export function listOffsetOf(shape: GridShape, header: number, offset: number, listTopOf: (row: number) => number | null): number {
  if (shape.rows.length === 0) return offset;
  const y = offset - header;
  const row = rowAt(shape, y);
  const top = listTopOf(row);
  return top === null ? offset : top + y - shape.tops[row]!;
}

/** The rows any part of which is on screen when the list is scrolled to `offset`. */
export function rowsInSight(shape: GridShape, offset: number, frame: GridFrame): GridRow[] {
  const from = offset - frame.header;
  const seen: GridRow[] = [];
  for (let at = rowAt(shape, from); at < shape.rows.length && shape.tops[at]! < from + frame.height; at++) {
    const row = shape.rows[at]!;
    if (shape.tops[at]! + heightOf(shape, row) > from) seen.push(row);
  }
  return seen;
}

export function maxOffset(shape: GridShape, frame: GridFrame): number {
  const last = shape.rows.length - 1;
  const end = last < 0 ? 0 : shape.tops[last]! + heightOf(shape, shape.rows[last]!);
  return Math.max(0, frame.header + end + frame.bottom - frame.height);
}

/**
 * Where `after` has to be scrolled so the picture at `at` on screen in `before` is still there. The title above the
 * grid doesn't change size, so a pinch on it leaves the scroll alone. Always inside the list, so never past its end.
 */
export function pinnedOffset(before: GridShape, after: GridShape, offset: number, at: { x: number; y: number }, frame: GridFrame): number {
  const y = offset + at.y - frame.header;
  const index = y < 0 ? null : tileAt(before.rows, before.tops, metricsOf(before.columns, before.size), at.x, y);
  const was = index === null ? null : spotOf(before, index);
  const is = index === null ? null : spotOf(after, index);
  const wanted = was && is ? frame.header + is.top + clamp((y - was.top) / before.size, 0, 1) * after.size - at.y : offset;
  return clamp(wanted, 0, maxOffset(after, frame));
}

export interface ReflowTile {
  tile: GridTile;
  key: string;
  /** Its corner on screen before and after; `from` is null for a tile that is new to the grid. */
  from: { x: number; y: number } | null;
  to: { x: number; y: number };
}

export interface ReflowMonth {
  row: Extract<GridRow, { type: "month" }>;
  from: number | null;
  to: number;
}

// The first file, not the post key: with grouping off a post has several tiles.
const tileKey = (tile: GridTile) => `${tile.account}/${tile.post.items[0]!.path}`;

/**
 * The grid's own FLIP (useFlip in src/components/gallery/use-flip.ts) when its files change at the same column count
 * (a filter, a sort, a delete): every tile and month title on screen afterwards, with where it was before (null if it
 * is new). A tile that is gone is not listed: it leaves at once, as on the PC. Empty when nothing moved, so a refresh
 * that changed nothing in sight costs no animation.
 */
export function reflowScene(
  before: GridShape,
  after: GridShape,
  oldOffset: number,
  newOffset: number,
  frame: GridFrame,
): { tiles: ReflowTile[]; months: ReflowMonth[] } {
  const was = new Map<string, { left: number; top: number }>();
  const wasMonth = new Map<string, number>();
  before.rows.forEach((row, at) => {
    if (row.type === "month") wasMonth.set(row.key, before.tops[at]!);
    else row.tiles.forEach(({ tile }, column) => was.set(tileKey(tile), { left: column * (before.size + GAP), top: before.tops[at]! }));
  });
  const onScreenBefore = (top: number) => frame.header + top - oldOffset;
  const onScreenAfter = (top: number) => frame.header + top - newOffset;
  const tiles: ReflowTile[] = [];
  const months: ReflowMonth[] = [];
  let moved = false;
  const start = rowAt(after, newOffset - frame.header);
  for (const row of rowsInSight(after, newOffset, frame)) {
    const at = after.rows.indexOf(row, start);
    const top = after.tops[at]!;
    if (row.type === "month") {
      const old = wasMonth.get(row.key);
      months.push({ row, from: old === undefined ? null : onScreenBefore(old), to: onScreenAfter(top) });
      continue;
    }
    row.tiles.forEach(({ tile }, column) => {
      const key = tileKey(tile);
      const old = was.get(key);
      const to = { x: column * (after.size + GAP), y: onScreenAfter(top) };
      const from = old ? { x: old.left, y: onScreenBefore(old.top) } : null;
      if (from && (Math.abs(from.x - to.x) > 0.5 || Math.abs(from.y - to.y) > 0.5)) moved = true;
      tiles.push({ tile, key, from, to });
    });
  }
  return moved ? { tiles, months } : { tiles: [], months: [] };
}

/**
 * Where to scroll when files come or go, so the first picture in sight stays where it is. At the top of the list
 * nothing is held, so new files show.
 */
export function heldOffset(before: GridShape, after: GridShape, offset: number, frame: GridFrame): number {
  const y = offset - frame.header;
  const first = y <= 0 ? null : tileAt(before.rows, before.tops, metricsOf(before.columns, before.size), 0, y);
  // The first picture may be one of those that went, so the few after it stand in.
  for (let index = first; index !== null && index < first! + 12; index++) {
    const was = spotOf(before, index);
    if (!was) break;
    for (let at = 0; at < after.rows.length; at++) {
      const row = after.rows[at]!;
      const first = was.tile.post.items[0]!.path;
      const holds = ({ tile }: { tile: GridTile }) => tile.account === was.tile.account && tile.post.items.some((item) => item.path === first);
      if (row.type !== "tiles" || !row.tiles.some(holds)) continue;
      return clamp(offset + after.tops[at]! - was.top, 0, maxOffset(after, frame));
    }
  }
  return clamp(offset, 0, maxOffset(after, frame));
}

/**
 * How far along the column choices a tile of `size` is, given the tile size of each: 0 is the first, 1.5 is half way
 * from the second to the third. Past either end it still gives a little, and less the further it is pushed.
 */
export function levelAt(sizes: readonly number[], size: number): number {
  "worklet";
  const last = sizes.length - 1;
  let at = 0;
  while (at < last - 1 && size < sizes[at + 1]!) at++;
  // In ratios, so the same spread of the fingers does as much at any size.
  const along = Math.log(sizes[at]! / size) / Math.log(sizes[at]! / sizes[at + 1]!);
  if (at === 0 && along < 0) return -rubberBand(-along, 0.25);
  if (at === last - 1 && along > 1) return last + rubberBand(along - 1, 0.25);
  return at + along;
}

/** Where a pinch that began at `start` settles when let go at `level`. A quarter of the way is enough to mean it. */
export function snapLevel(start: number, level: number, count: number): number {
  "worklet";
  const moved = level - start;
  if (Math.abs(moved) < 0.25) return start;
  return clamp(start + Math.sign(moved) * Math.max(1, Math.round(Math.abs(moved))), 0, count - 1);
}

/** The value at `level`, given one for each column choice. */
export function between(values: readonly number[], level: number): number {
  "worklet";
  const at = Math.max(0, Math.min(values.length - 2, Math.floor(level)));
  return values[at]! + (values[at + 1]! - values[at]!) * (level - at);
}

export interface MorphTile {
  tile: GridTile;
  /** Its corner on screen at each column choice. */
  x: number[];
  y: number[];
}

export interface MorphMonth {
  row: Extract<GridRow, { type: "month" }>;
  y: number[];
}

/**
 * Where every tile and month title goes as a pinch moves between `shapes`, the grid at each column choice, scrolled
 * to `offsets`. Only what is on screen at one of the `levels` is listed, so a long library costs no more than a short
 * one.
 */
export function morphScene(
  shapes: readonly GridShape[],
  offsets: readonly number[],
  frame: GridFrame,
  levels: readonly number[],
): { tiles: MorphTile[]; months: MorphMonth[] } {
  const tiles = new Set<number>();
  const months = new Map<string, MorphMonth["row"]>();
  for (const level of levels) {
    for (const row of rowsInSight(shapes[level]!, offsets[level]!, frame)) {
      if (row.type === "month") months.set(row.key, row);
      else for (const { index } of row.tiles) tiles.add(index);
    }
  }
  const onScreen = (top: number, level: number) => frame.header + top - offsets[level]!;
  const monthTops = shapes.map(
    (shape) => new Map(shape.rows.flatMap((row, at) => (row.type === "month" ? [[row.key, shape.tops[at]!] as const] : []))),
  );
  return {
    tiles: [...tiles].map((index) => {
      const spots = shapes.map((shape) => spotOf(shape, index)!);
      return { tile: spots[0]!.tile, x: spots.map((spot) => spot.left), y: spots.map((spot, level) => onScreen(spot.top, level)) };
    }),
    months: [...months.values()].map((row) => ({ row, y: monthTops.map((tops, level) => onScreen(tops.get(row.key)!, level)) })),
  };
}
