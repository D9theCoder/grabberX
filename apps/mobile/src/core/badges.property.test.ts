import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { BADGE, CORNER_GAP, cornerInset, countMark, countWord, coverMarks, DOT, TILE_EDGE, tileMarks, wordWidth } from "./badges";
import { cardLayout } from "./card-grid";
import { COLUMN_CHOICES, HOME_COLUMN_CHOICES } from "./library";
import { tileSize } from "./grid-geometry";

const ICON = 2 * BADGE.padding + BADGE.icon;
const shapes = [
  { cover: 10, badge: 8 },
  { cover: 22, badge: 9 },
  { cover: 12, badge: 8 },
];

describe("the marks on a picture", () => {
  holds(
    "marks on a tile never run into each other or over its edge",
    [
      fc.integer({ min: 320, max: 900 }),
      fc.constantFrom(...COLUMN_CHOICES),
      fc.record({ onPhone: fc.boolean(), parts: fc.integer({ min: 1, max: 120 }), star: fc.boolean(), smoothed: fc.boolean(), time: fc.constantFrom(null, "0:07", "12:34", "1:02:33", "Video") }),
    ],
    (width, columns, wanted) => {
      const size = tileSize(width, columns);
      const marks = tileMarks(size, wanted);
      const top = (marks.onPhone ? ICON : 0) + (marks.stack ? ICON + BADGE.gap + BADGE.digit * String(wanted.parts).length : 0);
      const bottom = (marks.star ? ICON : 0) + (marks.smoothed ? ICON : 0) + (marks.time ? wordWidth(wanted.time!) : 0);
      expect(Math.max(top, bottom)).toBeLessThanOrEqual(size - 2 * TILE_EDGE);
      // Nothing shows that the file isn't, and a favorite always says so.
      expect(marks.star).toBe(wanted.star);
      expect(marks.time && wanted.time === null).toBe(false);
      expect(marks.stack && wanted.parts < 2).toBe(false);
    },
  );
  holds(
    "New and Paused on a cover never touch, and are both words or both dots",
    [fc.integer({ min: 320, max: 900 }), fc.constantFrom(...HOME_COLUMN_CHOICES), fc.constantFrom(...shapes), fc.boolean(), fc.boolean()],
    (width, columns, shape, fresh, paused) => {
      const { cover } = cardLayout(width, columns);
      const { dot, inset } = coverMarks(cover, shape, { fresh, paused });
      const taken = (fresh ? (dot ? DOT : 38) : 0) + (paused ? (dot ? DOT : 68) : 0);
      expect(taken + 2 * inset).toBeLessThan(cover + 1);
    },
  );
  holds("a mark in a rounded corner is no nearer to it than the gap, and no further in than it has to be", [fc.integer({ min: 9, max: 40 }), fc.integer({ min: 4, max: 9 })], (corner, badge) => {
    // A mark whose own corner begins past the picture's is only near its edges.
    const across = (inset: number) => (inset >= corner - badge ? inset : corner - badge - Math.SQRT2 * (corner - badge - inset));
    const inset = cornerInset(corner, badge);
    expect(Math.min(inset, across(inset))).toBeGreaterThanOrEqual(CORNER_GAP - 1e-9);
    if (inset > 6 && inset < corner - badge) expect(across(inset - 1)).toBeLessThan(CORNER_GAP);
  });
  holds("a count has room for all its words at the largest text size, and stays over its icon", [fc.integer({ min: 1, max: 100_000 })], (count) => {
    const { width, right } = countMark(count);
    // Inter's bold digits are 0.65 of the text's size wide, and the badge's edge takes 1.5 on each side.
    expect(width - 3).toBeGreaterThanOrEqual(countWord(count).length * 10 * 1.15 * 0.65);
    expect(-right).toBeLessThan(width / 2 + 1);
    expect(-right).toBeLessThanOrEqual(14);
  });
});
