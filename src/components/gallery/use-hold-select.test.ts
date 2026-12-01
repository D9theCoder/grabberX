import { describe, expect, it } from "vitest";
import {
  decidePressMove,
  HOLD_MS,
  HOLD_TOLERANCE,
  MOUSE_DRAG_THRESHOLD,
  startsHoldTimer,
} from "@/components/gallery/use-hold-select";

describe("press and hold timing", () => {
  it("keeps the values of docs/DESIGN.md 6.5", () => {
    expect([HOLD_MS, HOLD_TOLERANCE, MOUSE_DRAG_THRESHOLD]).toEqual([500, 10, 6]);
  });

  const plain = { shiftKey: false, ctrlKey: false, metaKey: false };

  it("only waits on a timer while browsing", () => {
    expect(startsHoldTimer(false, plain)).toBe(true);
    expect(startsHoldTimer(true, plain)).toBe(false);
  });

  it.each(["shiftKey", "ctrlKey", "metaKey"] as const)("leaves a press with %s to the click", (key) => {
    expect(startsHoldTimer(false, { ...plain, [key]: true })).toBe(false);
  });
});

describe("decidePressMove while browsing", () => {
  it.each(["touch", "pen"])("lets %s wander 10 px, then scrolls in any direction", (pointerType) => {
    expect(decidePressMove(false, pointerType, 10, 0)).toBe("wait");
    expect(decidePressMove(false, pointerType, 0, -10)).toBe("wait");
    expect(decidePressMove(false, pointerType, 11, 0)).toBe("scroll");
    expect(decidePressMove(false, pointerType, 0, 11)).toBe("scroll");
    expect(decidePressMove(false, pointerType, 8, 8)).toBe("scroll");
  });

  it("starts a mouse drag past 6 px", () => {
    expect(decidePressMove(false, "mouse", 6, 0)).toBe("wait");
    expect(decidePressMove(false, "mouse", 0, 7)).toBe("drag");
  });
});

describe("decidePressMove while selecting", () => {
  it("decides a touch by its axis after 10 px", () => {
    expect(decidePressMove(true, "touch", 10, 0)).toBe("wait");
    expect(decidePressMove(true, "touch", 14, 5)).toBe("drag");
    expect(decidePressMove(true, "touch", -14, -5)).toBe("drag");
    expect(decidePressMove(true, "touch", 12, 12)).toBe("drag");
    expect(decidePressMove(true, "touch", 5, 14)).toBe("scroll");
    expect(decidePressMove(true, "touch", -5, -14)).toBe("scroll");
  });

  it.each(["mouse", "pen"])("drags a %s past 6 px in any direction", (pointerType) => {
    expect(decidePressMove(true, pointerType, 6, 0)).toBe("wait");
    expect(decidePressMove(true, pointerType, 0, 7)).toBe("drag");
    expect(decidePressMove(true, pointerType, -7, 0)).toBe("drag");
  });
});
