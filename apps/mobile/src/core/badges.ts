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

/** How far a mark sits from a rounded corner, so that both corners have one centre. */
export const cornerInset = (corner: number, badge: number) => Math.max(6, corner - badge);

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
