import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { BUTTON, pieceCorners, rowCorners, splitCorners, SPRINGS } from "./expressive";
import type { Corners } from "./expressive";

const all = (corners: Corners) => [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft];
const height = fc.constantFrom(...Object.values(BUTTON).map((size) => size.height));

describe("the shapes of Material 3 Expressive", () => {
  holds("no corner is rounder than half of its control, pressed or not", [fc.integer({ min: 1, max: 8 }), fc.nat(7), height, fc.boolean()], (count, at, tall, chosen) => {
    const index = at % count;
    const shapes = [pieceCorners(index, count, tall, chosen), splitCorners("action", tall), splitCorners("menu", tall, chosen)];
    for (const { rest, pressed } of shapes) for (const corner of [...all(rest), ...all(pressed)]) expect(corner > 0 && corner <= tall / 2).toBe(true);
  });
  holds("the chosen piece of a group is told by its shape, not by colour alone, unless it is the only one", [fc.integer({ min: 2, max: 8 }), fc.nat(7), height], (count, at, tall) => {
    const index = at % count;
    expect(all(pieceCorners(index, count, tall, true).rest)).not.toEqual(all(pieceCorners(index, count, tall, false).rest));
  });
  holds("a group is round only where it ends", [fc.integer({ min: 1, max: 8 }), fc.nat(7), fc.integer({ min: 9, max: 40 })], (count, at, outer) => {
    const index = at % count;
    const corners = rowCorners(index, count, outer, 4);
    expect([corners.topLeft === outer, corners.bottomRight === outer]).toEqual([index === 0, index === count - 1]);
  });
  holds("a colour's spring never goes past its end, and a shape's always comes to rest", [fc.constantFrom(...Object.entries(SPRINGS))], ([name, { stiffness, damping, mass }]) => {
    const ratio = damping / (2 * Math.sqrt(stiffness * mass));
    expect(ratio > 0.5 && ratio <= 1.000001).toBe(true);
    if (name === "effects") expect(ratio).toBeCloseTo(1);
  });
});
