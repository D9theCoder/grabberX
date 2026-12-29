/**
 * Which marks fit on a picture, and where. The widths are those of `ui/badge.tsx`, rounded up, so two marks never run into
 * each other however small a tile or cover is. What is left out is still read out by a screen reader.
 */

export const BADGE = { height: 18, padding: 5, gap: 3, icon: 12, digit: 7, colon: 4 };
/** From a tile's edge, and between two marks beside each other. */
export const TILE_EDGE = 4;
const BETWEEN = 4;

const iconMark = 2 * BADGE.padding + BADGE.icon;
export const wordWidth = (word: string) => [...word].reduce((sum, letter) => sum + (letter === ":" ? BADGE.colon : BADGE.digit), 2 * BADGE.padding);

export interface TileMarks {
  onPhone: boolean;
  stack: boolean;
  star: boolean;
  smoothed: boolean;
  time: boolean;
}

/** Of the marks a tile of `size` has, those there is room for. The star outlives the length, and both outlive the smooth mark. */
export function tileMarks(size: number, wanted: { onPhone: boolean; parts: number; star: boolean; smoothed: boolean; time: string | null }): TileMarks {
  const room = size - 2 * TILE_EDGE;
  const stack = wanted.parts > 1 ? iconMark + BADGE.gap + BADGE.digit * String(wanted.parts).length : 0;
  const time = wanted.time === null ? 0 : wordWidth(wanted.time);
  const star = wanted.star && iconMark <= room;
  const timed = time > 0 && time + (star ? iconMark + BETWEEN : 0) <= room;
  return {
    onPhone: wanted.onPhone && iconMark + (stack ? stack + BETWEEN : 0) <= room,
    stack: stack > 0 && stack <= room,
    star,
    smoothed: wanted.smoothed && iconMark + (star ? iconMark + BETWEEN : 0) + (timed ? time + BETWEEN : 0) <= room,
    time: timed,
  };
}

/** What is left of the picture between a mark and a rounded corner, measured across the corner. */
export const CORNER_GAP = 5;
/**
 * How far a mark sits from the two edges at a rounded corner: as near as that gap lets it. One centre for both corners put it
 * so far in on a round cover that it seemed to float.
 */
export const cornerInset = (corner: number, badge: number) => Math.max(6, Math.ceil(corner - badge - Math.max(0, corner - badge - CORNER_GAP) / Math.SQRT2));

/** A count on an icon of the toolbar. Its words keep their size, as the icon does. The next icon begins 20 from this one. */
const COUNT = { height: 17, digit: 6.6, side: 3.5, over: 9, most: 16 };
export const countWord = (count: number) => (count > 99 ? "99+" : String(count));
/**
 * How wide it is and how far it stands out over the icon's right edge. Android gives a mark no more than the icon's own width
 * unless it is told, and "99+" became "…".
 */
export function countMark(count: number): { width: number; right: number } {
  const width = Math.max(COUNT.height, Math.ceil(countWord(count).length * COUNT.digit + 2 * COUNT.side));
  return { width, right: -Math.min(COUNT.most, COUNT.over + width - COUNT.height) };
}

const NEW_WIDTH = 38;
const PAUSED_WIDTH = 68;
export const DOT = 10;

/** How an album's cover says "New" (top left) and "Paused" (top right): in words where all of them fit, else as dots. */
export function coverMarks(cover: number, shape: { cover: number; badge: number }, marks: { fresh: boolean; paused: boolean }): { dot: boolean; inset: number } {
  const inset = cornerInset(shape.cover, shape.badge);
  const words = (marks.fresh ? NEW_WIDTH : 0) + (marks.paused ? PAUSED_WIDTH : 0) + (marks.fresh && marks.paused ? BETWEEN : 0);
  const dot = cover < 64 || words + 2 * inset > cover;
  return { dot, inset: dot ? 6 : inset };
}
