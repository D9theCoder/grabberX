import { describe, expect, it } from "vitest";
import { bufferedShare, clock, playedOut } from "./playback";

describe("clock", () => {
  it("has a time for the start and for a length nobody knows yet", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(75)).toBe("1:15");
  });
});

describe("playedOut", () => {
  it("is played out on the last frame, or just short of the length for a stream", () => {
    expect(playedOut(60, 60, false)).toBe(true);
    expect(playedOut(59.8, 60, false)).toBe(false);
    expect(playedOut(0, 0, false)).toBe(false);

    expect(playedOut(59.8, 60, true)).toBe(true);
    expect(playedOut(59, 60, true)).toBe(false);
  });
});

describe("bufferedShare", () => {
  it("counts a stream's buffered part from where it begins, and nothing while the player can't say", () => {
    expect(bufferedShare(10, 0, 40)).toBe(0.25);
    expect(bufferedShare(10, 20, 40)).toBe(0.75);
    expect(bufferedShare(50, 20, 40)).toBe(1);

    expect(bufferedShare(-1, 20, 40)).toBe(0);
    expect(bufferedShare(0, 20, 40)).toBe(0);
    expect(bufferedShare(10, 0, 0)).toBe(0);
  });
});
