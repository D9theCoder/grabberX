import { describe, expect, it } from "vitest";
import { cardAt, cardLayout, cardLayouts, cardOpening, cardsInSight, coverSpot, heldCardOffset, maxCardOffset } from "./card-grid";
import { fadeStep, FADE_THRESHOLD } from "./pinch-fade";

const WIDTH = 400;
const FRAME = { header: 120, bottom: 100, view: 800 };

describe("cardLayout", () => {
  it("adds up a card from its parts, at every count", () => {
    for (const layout of cardLayouts(WIDTH)) {
      expect(layout.cardWidth * layout.columns + 2 * layout.listInset).toBeCloseTo(WIDTH);
      expect(layout.cover).toBeCloseTo(layout.cardWidth - 2 * layout.cardInset);
      expect(layout.height).toBeCloseTo(layout.cover + layout.nameGap + layout.nameHeight + layout.countHeight + layout.bottom);
    }
  });

  it("keeps two across as it was: 9 px either side and 7 around each cover", () => {
    const two = cardLayout(WIDTH, 2);
    expect(two.listInset).toBe(9);
    expect(two.cardInset).toBe(7);
    expect(two.countHeight).toBeGreaterThan(0);
  });

  it("drops the count line at six across", () => {
    expect(cardLayout(WIDTH, 6).countHeight).toBe(0);
  });

  it("grows the text lines with the phone's text size", () => {
    expect(cardLayout(WIDTH, 2, 1.5).nameHeight).toBe(30);
    expect(cardLayout(WIDTH, 2, 1.5).height).toBeGreaterThan(cardLayout(WIDTH, 2).height);
  });
});

describe("coverSpot and cardAt", () => {
  it("finds the card each cover belongs to", () => {
    const four = cardLayout(WIDTH, 4);
    for (const index of [0, 3, 4, 9]) {
      const spot = coverSpot(four, index);
      expect(cardAt(four, 20, spot.x + spot.size / 2, spot.y + spot.size / 2)).toBe(index);
    }
  });

  it("takes the last card past the end and none above the first row", () => {
    const two = cardLayout(WIDTH, 2);
    expect(cardAt(two, 3, WIDTH - 10, two.height * 5)).toBe(2);
    expect(cardAt(two, 3, 10, -1)).toBeNull();
  });
});

describe("heldCardOffset", () => {
  it("keeps the card under the fingers under them", () => {
    const [two, four, six] = cardLayouts(WIDTH);
    // Far enough down that no grid meets its top or end.
    const count = 2000;
    const offset = 20000;
    const at = { x: 300, y: 400 };
    const index = cardAt(two!, count, at.x, offset + at.y - FRAME.header)!;
    for (const after of [four!, six!]) {
      const next = heldCardOffset(two!, after, count, offset, at, FRAME);
      const top = FRAME.header + Math.floor(index / after.columns) * after.height - next;
      expect(at.y).toBeGreaterThanOrEqual(top - 0.001);
      expect(at.y).toBeLessThanOrEqual(top + after.height + 0.001);
    }
  });

  it("stays inside the list", () => {
    const [two, , six] = cardLayouts(WIDTH);
    expect(heldCardOffset(two!, six!, 10, 0, { x: 100, y: 700 }, FRAME)).toBe(0);
    const end = maxCardOffset(six!, 200, FRAME);
    expect(heldCardOffset(two!, six!, 200, 200 * two!.height, { x: 100, y: 10 }, FRAME)).toBeLessThanOrEqual(end);
  });

  it("leaves the list where it is with the fingers on the title", () => {
    const [two, four] = cardLayouts(WIDTH);
    expect(heldCardOffset(two!, four!, 50, 30, { x: 100, y: 20 }, FRAME)).toBe(30);
  });
});

describe("cardOpening", () => {
  it("starts at the row's first card and how far into it", () => {
    const four = cardLayout(WIDTH, 4);
    const offset = FRAME.header + 3 * four.height + 10;
    expect(cardOpening(four, 40, offset, FRAME.header)).toEqual({ index: 12, into: expect.closeTo(10) as number });
  });

  it("starts in the title above the first row", () => {
    expect(cardOpening(cardLayout(WIDTH, 2), 40, 50, FRAME.header)).toEqual({ index: 0, into: -70 });
  });
});

describe("cardsInSight", () => {
  it("covers every layout's screen", () => {
    const layouts = cardLayouts(WIDTH);
    const shown = cardsInSight(layouts, [0, 0, 0], 500, FRAME);
    expect(shown[0]).toBe(0);
    const six = layouts[2]!;
    expect(shown.length).toBeGreaterThanOrEqual(Math.floor((FRAME.view - FRAME.header) / six.height) * 6);
  });
});

describe("fadeStep", () => {
  it("steps once the fingers have gone far enough either way", () => {
    expect(fadeStep(1.1, 1)).toBe(0);
    expect(fadeStep(FADE_THRESHOLD, 1)).toBe(-1);
    expect(fadeStep(1 / FADE_THRESHOLD, 1)).toBe(1);
    expect(fadeStep(1.4 * FADE_THRESHOLD, 1.4)).toBe(-1);
  });
});
