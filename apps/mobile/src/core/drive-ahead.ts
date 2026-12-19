/**
 * Which previews to fetch from Google Drive ahead of the grid, best first: the rows on screen, then the next screens in
 * the direction the grid is moving, then one screen back. On a network that costs nothing by the megabyte, the rest of
 * the album follows, nearest first, up to `limit`.
 */
import type { GridRow } from "./library";

export interface AheadWindow {
  rows: readonly GridRow[];
  /** Top of each row in the grid's own measure, as `rowTops` gives them. */
  tops: readonly number[];
  /** How far the grid is scrolled, in the same measure, from the top of its first row. */
  from: number;
  height: number;
  /** -1 for up, 1 for down. */
  direction: -1 | 1;
  /** Screens fetched ahead in the direction of the scroll. */
  screens: number;
  whole: boolean;
  limit: number;
}

type Tile = Extract<GridRow, { type: "tiles" }>["tiles"][number]["tile"];

export function thumbsAhead(window: AheadWindow, uriOf: (tile: Tile) => string | null): string[] {
  const { rows, tops, from, height, direction, screens, whole, limit } = window;
  const to = from + height;
  const ahead = direction > 0 ? [to, to + screens * height] : [from - screens * height, from];
  const behind = direction > 0 ? [from - height, from] : [to, to + height];
  const ranked: { rank: number; distance: number; index: number }[] = [];
  rows.forEach((row, index) => {
    if (row.type !== "tiles") return;
    const top = tops[index] ?? 0;
    const bottom = tops[index + 1] ?? top + 1;
    const meets = ([a, b]: number[]) => bottom > a! && top < b!;
    const distance = top >= to ? top - to : bottom <= from ? from - bottom : 0;
    const rank = meets([from, to]) ? 0 : meets(ahead) ? 1 : meets(behind) ? 2 : whole ? 3 : -1;
    if (rank >= 0) ranked.push({ rank, distance, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.index - b.index);
  const uris: string[] = [];
  const seen = new Set<string>();
  for (const { index } of ranked) {
    const row = rows[index];
    if (row?.type !== "tiles") continue;
    for (const { tile } of row.tiles) {
      const uri = uriOf(tile);
      if (uri === null || seen.has(uri)) continue;
      seen.add(uri);
      uris.push(uri);
      if (uris.length >= limit) return uris;
    }
  }
  return uris;
}
