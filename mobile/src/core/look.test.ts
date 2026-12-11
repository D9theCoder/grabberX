import { describe, expect, it } from "vitest";
import { matchingCards, parseLook, placeMenu, tabScroll, titleCase } from "./look";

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

  it("shrinks going down and returns going up", () => {
    const down = tabScroll(top, 200);
    expect(down.small).toBe(true);
    expect(tabScroll(down, 150).small).toBe(false);
  });

  it("ignores a jitter", () => {
    const down = tabScroll(top, 200);
    expect(tabScroll(down, 195)).toBe(down);
  });

  it("is full size at the top", () => {
    expect(tabScroll({ y: 30, small: true }, 10).small).toBe(false);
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
