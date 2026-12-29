import { tileIds } from "@grabberx/shared/gallery/sections";
import type { GridTile } from "@grabberx/shared/gallery/sections";
import type { GridRow } from "./library";

export interface GridMetrics {
  columns: number;
  tile: number;
  gap: number;
  monthHeight: number;
}

/** Where each row starts, measured from the first row. Every row has a fixed height, so nothing is measured. */
export function rowTops(rows: readonly GridRow[], { tile, gap, monthHeight }: GridMetrics): number[] {
  const tops: number[] = [];
  let top = 0;
  for (const row of rows) {
    tops.push(top);
    top += row.type === "month" ? monthHeight : tile + gap;
  }
  return tops;
}

/** How many rows from the first end at or above `y`, measured from the first row. Of the last row nothing says where it ends. */
export function rowsAbove(tops: readonly number[], y: number): number {
  let low = 0;
  let high = Math.max(0, tops.length - 1);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (tops[middle]! <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * The title of the last month that starts at or above `y`, measured from the first row. Null above the first.
 * `months` are the rows that are month titles, in order.
 */
export function monthAt(rows: readonly GridRow[], months: readonly number[], tops: readonly number[], y: number): string | null {
  let low = 0;
  let high = months.length - 1;
  let title: string | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const at = months[middle]!;
    const row = rows[at];
    if (row?.type === "month" && tops[at]! <= y) {
      title = row.title;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return title;
}

/** "September 2026" as "Sep 2026", for a toolbar without the room. Any other title stays as it is. */
export const shortMonth = (title: string) => title.replace(/^(\p{L}{3})\p{L}+ (\d{4})$/u, "$1 $2");

/**
 * The tile under a point, for a drag. Over a month title or past the end of a short row it answers the tile
 * before, so a sweep never loses its place; above the first tile it answers the first.
 */
export function tileAt(rows: readonly GridRow[], tops: readonly number[], metrics: GridMetrics, x: number, y: number): number | null {
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (tops[middle]! <= y) low = middle;
    else high = middle - 1;
  }
  const row = rows[low];
  if (!row) return null;
  if (row.type === "tiles") {
    const column = Math.max(0, Math.min(metrics.columns - 1, Math.floor(x / (metrics.tile + metrics.gap))));
    return (row.tiles[column] ?? row.tiles[row.tiles.length - 1])!.index;
  }
  for (let i = low - 1; i >= 0; i--) {
    const before = rows[i]!;
    if (before.type === "tiles") return before.tiles[before.tiles.length - 1]!.index;
  }
  const after = rows[low + 1];
  return after?.type === "tiles" ? after.tiles[0]!.index : null;
}

/** One drag: every tile from where it began to where it is now, added to (or taken from) what was selected before. */
export interface Sweep {
  start: number;
  remove: boolean;
  base: ReadonlySet<string>;
}

/** A drag that begins on a selected tile while selecting takes tiles out; any other puts them in. */
export function beginSweep(tiles: readonly GridTile[], selected: ReadonlySet<string>, selecting: boolean, start: number): Sweep {
  const tile = tiles[start];
  const remove = selecting && tile !== undefined && tileIds(tile).every((id) => selected.has(id));
  return { start, remove, base: selected };
}

export function sweepTo(tiles: readonly GridTile[], sweep: Sweep, target: number): Set<string> {
  const next = new Set(sweep.base);
  for (let index = Math.min(sweep.start, target); index <= Math.max(sweep.start, target); index++) {
    const tile = tiles[index];
    if (!tile) continue;
    for (const id of tileIds(tile)) {
      if (sweep.remove) next.delete(id);
      else next.add(id);
    }
  }
  return next;
}
