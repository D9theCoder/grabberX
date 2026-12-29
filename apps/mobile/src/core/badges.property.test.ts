import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { BADGE, coverMarks, DOT, TILE_EDGE, tileMarks, wordWidth } from "./badges";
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
});
