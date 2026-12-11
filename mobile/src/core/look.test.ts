import { describe, expect, it } from "vitest";
import { matchingCards, parseLook, placeMenu, tabScroll, titleCase } from "./look";
import type { ScrollPosition, TabScroll } from "./look";

describe("parseLook", () => {
  it("is Classic unless Liquid Glass was chosen", () => {
    expect(parseLook(null)).toBe("classic");
    expect(parseLook("")).toBe("classic");
    expect(parseLook("something else")).toBe("classic");
    expect(parseLook("glass\n")).toBe("glass");
  });
});

describe("titleCase", () => {
  it("capitalizes words but not the small ones in the middle", () => {
    expect(titleCase("Offline on phones")).toBe("Offline on Phones");
    expect(titleCase("Automatic updates")).toBe("Automatic Updates");
    expect(titleCase("Sort by")).toBe("Sort By");
  });

  it("leaves words that carry their own capitals", () => {
    expect(titleCase("Open grabberX on the PC")).toBe("Open grabberX on the PC");
  });
});

describe("tabScroll", () => {
  const top = { y: 0, small: false };
  /** The bar after the list has been at each of these places in turn. */
  const after = (ys: number[], from: TabScroll = top, heights: Omit<ScrollPosition, "y"> = {}) =>
    ys.reduce((last, y) => tabScroll(last, { y, ...heights }), from);

  it("shrinks after 48 points down, however slowly they are covered", () => {
    expect(after([100], { y: 53, small: false }).small).toBe(false);
    expect(after([100], { y: 52, small: false }).small).toBe(true);
    expect(after([110, 120, 130, 140, 147], { y: 100, small: false }).small).toBe(false);
    expect(after([110, 120, 130, 140, 148], { y: 100, small: false }).small).toBe(true);
  });

  it("comes back after 32 points up", () => {
    expect(after([169], { y: 200, small: true }).small).toBe(true);
    expect(after([168], { y: 200, small: true }).small).toBe(false);
    expect(after([190, 180, 170, 168], { y: 200, small: true }).small).toBe(false);
  });

  it("measures from where the finger turned", () => {
    expect(after([300, 269], { y: 200, small: true }).small).toBe(true);
    expect(after([300, 268], { y: 200, small: true }).small).toBe(false);
    expect(after([100, 147], { y: 200, small: false }).small).toBe(false);
    expect(after([100, 148], { y: 200, small: false }).small).toBe(true);
  });

  it("ignores a jitter", () => {
    const down = after([200]);
    expect(after([188, 200, 190, 200], down).small).toBe(true);
    const still = { y: 200, small: false };
    expect(after([230, 205, 225], still).small).toBe(false);
  });

  it("is full size at the top", () => {
    expect(after([32], { y: 200, small: true }).small).toBe(false);
  });

  it("stays full size on a list that hardly scrolls", () => {
    expect(after([60, 120], top, { layoutHeight: 800, contentHeight: 920 }).small).toBe(false);
    expect(after([40], { y: 100, small: true }, { layoutHeight: 800, contentHeight: 700 }).small).toBe(false);
    expect(after([60, 120], top, { layoutHeight: 800, contentHeight: 1200 }).small).toBe(true);
  });

  it("does not move for a bounce off the bottom", () => {
    const heights = { layoutHeight: 800, contentHeight: 2000 };
    const down = after([500, 1000], top, heights);
    expect(down.small).toBe(true);
    // Past the end, back to it, and a little above where the end zone starts.
    expect(after([1200, 1260, 1180, 1200, 1150], down, heights).small).toBe(true);
    // Going back up for real still brings the bar.
    expect(after([1200, 1140], down, heights).small).toBe(false);
    const full = { y: 1190, small: false };
    expect(after([1200, 1260, 1200], full, heights).small).toBe(false);
  });
});

describe("placeMenu", () => {
  const screen = { width: 400, height: 800 };
  const insets = { top: 30, bottom: 20 };

  it("grows down and to the left from a button at the top right", () => {
    const place = placeMenu({ x: 340, y: 40, width: 44, height: 44 }, screen, insets, 260);
    expect(place).toMatchObject({ top: 42, left: 124, origin: "top right" });
  });

  it("grows up from a button near the bottom, and stays on screen", () => {
    const place = placeMenu({ x: 4, y: 700, width: 44, height: 44 }, screen, insets, 260);
    expect(place.origin).toBe("bottom left");
    expect(place.left).toBe(12);
    expect(place.bottom).toBe(56);
    expect(place.maxHeight).toBe(702);
  });

  it("sits in the middle at the bottom when nothing is known about the button", () => {
    expect(placeMenu(null, screen, insets, 260)).toMatchObject({ left: 70 });
  });
});

describe("matchingCards", () => {
  const cards = ["beta", "Alpha", "gamma"].map((folder) => ({ folder, files: 1, bytes: 1 }));

  it("matches any part of the name, whatever the case", () => {
    expect(matchingCards(cards, " AL ").map((card) => card.folder)).toEqual(["Alpha"]);
  });

  it("lists everything by name when nothing is typed", () => {
    expect(matchingCards(cards, "").map((card) => card.folder)).toEqual(["Alpha", "beta", "gamma"]);
  });
});
