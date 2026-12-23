import { describe, expect, it } from "vitest";
import { STRIP_WHEEL_START, stripWheel } from "@/lib/motion";

/** The files each event asks for, `gap` ms apart. */
function turn(deltas: number[], gap: number) {
  let state = STRIP_WHEEL_START;
  return deltas.map((deltaY, index) => {
    const result = stripWheel(state, { deltaY, deltaMode: 0 }, index * gap);
    state = result.state;
    return result.files;
  });
}

describe("the wheel over the filmstrip", () => {
  it("moves one file for one notch, gathers pace while it spins, and takes a trackpad's swipe for one", () => {
    expect(turn([100, 100, 100], 300)).toEqual([1, 1, 1]);
    expect(turn([-100], 300)).toEqual([-1]);
    expect(turn(Array.from({ length: 10 }, () => 100), 50)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 4, 4]);
    expect(turn([100, 100, 100, -100], 50)).toEqual([1, 1, 2, -1]);
    expect(turn([4, 20, 80, 140, 60, 10], 16)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
