import { describe, expect, it } from "vitest";
import { placeMenu } from "./look";

const screen = { width: 400, height: 800 };
const insets = { top: 30, bottom: 20 };
/** A button 40 dp tall at `y`. */
const button = (y: number) => ({ x: 340, y, width: 44, height: 40 });

describe("placeMenu", () => {
  it("lies below the button while its height fits there", () => {
    expect(placeMenu(button(500), screen, insets, 200, 200)).toMatchObject({ top: 548, origin: "top right" });
  });

  it("goes above the button once it no longer fits below", () => {
    expect(placeMenu(button(700), screen, insets, 200, 200)).toMatchObject({ bottom: 108, origin: "bottom right" });
  });

  it("takes the side with more room for a menu that fits neither, or whose height is not known", () => {
    const tall = placeMenu(button(500), screen, insets, 200, 2000);
    expect(tall.top).toBeUndefined();
    expect(tall.maxHeight).toBe(450);
    expect(placeMenu(button(500), screen, insets, 200)).toEqual(tall);
    expect(placeMenu(button(100), screen, insets, 200).top).toBe(148);
  });

  it("keeps the side it was measured at when the menu fills it", () => {
    const { maxHeight } = placeMenu(button(500), screen, insets, 200);
    expect(placeMenu(button(500), screen, insets, 200, maxHeight).maxHeight).toBe(maxHeight);
  });
});
