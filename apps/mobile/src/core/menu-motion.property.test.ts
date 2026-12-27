import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { closingTime, openingTime, rowIn, rowsOutTime, SWELL_GAP, swellAt, swellOf, swellShape } from "./menu-motion";

const RADIUS = 24;
const scene = fc
  .record({ width: fc.integer({ min: 40, max: 300 }), height: fc.integer({ min: 32, max: 62 }), tall: fc.integer({ min: 56, max: 600 }), side: fc.integer({ min: -150, max: 150 }), below: fc.boolean(), rows: fc.nat(20), necked: fc.boolean() })
  .map(({ width, height, tall, side, below, rows, necked }) => {
    const control = { x: 150, y: 700, width, height };
    const menu = { x: 150 + side, y: below ? 700 + height + SWELL_GAP : 700 - SWELL_GAP - tall, width: 268, height: tall };
    return { control, menu, swell: swellOf(control, menu, RADIUS, rows, necked), rows, below };
  });
type Scene = typeof scene extends fc.Arbitrary<infer T> ? T : never;
const at = ({ swell, control, menu }: Scene, seconds: number) => swellShape(swellAt(swell.open, seconds), swellAt(swell.bridge, seconds), control, menu, RADIUS);
const sides = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => [x - width / 2, y - height / 2, x + width / 2, y + height / 2];
const furthest = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i]!)));

holds("a menu begins hidden in its control and ends exactly in its place, with the control as it was", [scene], (one) => {
  const [first, last] = [at(one, 0), at(one, one.swell.length)];
  const { control, menu } = one;
  const [left, top, right, bottom] = sides(first);
  expect(left! >= control.x && right! <= control.x + control.width && top! >= control.y && bottom! <= control.y + control.height).toBe(true);
  expect(furthest(sides(last), [menu.x, menu.y, menu.x + menu.width, menu.y + menu.height])).toBeLessThan(1e-6);
  for (const { sag, squeezeX, squeezeY, neckSoft } of [first, last]) expect([sag, squeezeX, squeezeY, neckSoft].map(Math.abs)).toEqual([0, 1, 1, 0]);
  expect([first.emerged, last.emerged]).toEqual([0, 1]);
});

holds("closing begins where nothing is seen to jump, and slows down as it comes home", [scene, fc.constantFrom("default" as const, "quick" as const), fc.constantFrom(60, 90, 120, 144)], (one, tempo, hz) => {
  expect(furthest(sides(at(one, one.swell.settled)), sides(at(one, one.swell.length)))).toBeLessThan(0.4 + 0.005 * (one.menu.height + 300));
  const whole = closingTime(one.swell.settled, tempo) / 1000;
  // The last three frames, the last of them at its very end.
  const path = [2, 1, 0].map((left) => at(one, Math.min(one.swell.settled, (one.swell.settled * left) / hz / whole)));
  const steps = path.slice(1).map((shape, i) => furthest(sides(shape), sides(path[i]!)));
  expect(steps[1]!).toBeLessThanOrEqual(steps[0]!);
  expect(path.at(-1)!.emerged).toBe(0);
});

holds("closing takes as long as the PC's: about 0.4 s from a full menu", [scene], ({ swell }) => {
  expect(closingTime(swell.settled, "default")).toBeLessThan(410);
  expect(closingTime(swell.settled, "default")).toBeGreaterThan(120);
});

holds("the quick tempo is the same motion, sooner", [scene], ({ swell }) => {
  expect(openingTime(swell, 0, "quick")).toBeLessThan(openingTime(swell, 0, "default") / 2);
  expect(closingTime(swell.settled, "quick")).toBeLessThan(closingTime(swell.settled, "default"));
  expect(rowsOutTime("quick")).toBeLessThan(rowsOutTime("default"));
  // The PC's: in place within 250 ms, gone within 200 once the rows are.
  const placed = swell.open.findIndex((open) => open > 0.95) / 240;
  expect((placed * 1000) / 2.12).toBeLessThan(250);
});

holds("every row has risen when the menu has opened, the first ones first", [scene, fc.nat(30)], ({ swell, rows }, place) => {
  expect(rowIn(swell.rows.at(-1)!, Math.min(place, rows))).toBe(1);
  expect(rowIn(0.1, place)).toBeGreaterThanOrEqual(rowIn(0.1, place + 1));
  expect(rowIn(0, place)).toBe(0);
});
