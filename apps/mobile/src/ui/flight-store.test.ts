import { afterEach, describe, expect, it, vi } from "vitest";
import {
  currentFlights,
  flightFrame,
  flightLayout,
  fly,
  hasLandings,
  holdAway,
  interruptLandings,
  isAway,
  watchAway,
  whileLanding,
} from "./flight-store";

const tile = { left: 10, top: 500, width: 120, height: 120 };
const full = { left: 0, top: 200, width: 400, height: 300 };
const spec = { source: "picture", from: tile, to: full };

afterEach(() => {
  for (const flight of currentFlights()) expect.soft(flight, "a copy was left on screen").toBeUndefined();
  vi.useRealTimers();
});

describe("holdAway", () => {
  it("keeps a picture away until the last holder lets go", () => {
    const first = holdAway("a");
    const second = holdAway("a");
    first();
    expect(isAway("a")).toBe(true);
    second();
    expect(isAway("a")).toBe(false);
  });

  it("lets each holder give back only its own, however often it tries", () => {
    const first = holdAway("a");
    const second = holdAway("a");
    first();
    first();
    expect(isAway("a")).toBe(true);
    second();
  });

  it("is not undone by a holder that lets go after someone else has taken the picture", () => {
    const stale = holdAway("a");
    stale();
    const current = holdAway("a");
    stale();
    expect(isAway("a")).toBe(true);
    current();
  });

  it("tells only the tile concerned, and only when it changes", () => {
    const a = vi.fn();
    const b = vi.fn();
    const stop = [watchAway("a", a), watchAway("b", b)];
    const first = holdAway("a");
    const second = holdAway("a");
    first();
    expect(a).toHaveBeenCalledTimes(1);
    second();
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).not.toHaveBeenCalled();
    for (const end of stop) end();
  });

  it("leaves nothing ghosted when openings and closings overlap in any order", () => {
    const keys = ["a", "b", "c"];
    const open: (() => void)[] = [];
    for (let step = 0; step < 60; step++) {
      open.push(holdAway(keys[step % keys.length]!));
      // Lets go of an older, a newer or an already released hold.
      if (step % 2) open[(step * 7) % open.length]!();
    }
    for (const release of open.reverse()) release();
    expect(keys.filter(isAway)).toEqual([]);
  });
});

describe("flight.cancel", () => {
  it("takes the copy off the screen and settles `landed` at once", async () => {
    vi.useFakeTimers();
    const landed = vi.fn();
    const flight = fly(spec);
    void flight.landed.then(landed);
    flight.cancel();
    await Promise.resolve();
    expect(currentFlights()).toHaveLength(0);
    expect(landed).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is harmless twice, and with `end` on either side of it", () => {
    const flight = fly(spec);
    flight.end();
    flight.cancel();
    flight.cancel();
    flight.end();
    expect(currentFlights()).toHaveLength(0);
  });

  it("leaves the other copies flying", () => {
    const first = fly(spec);
    const second = fly(spec);
    first.cancel();
    expect(currentFlights()).toHaveLength(1);
    second.cancel();
  });
});

describe("a grid used while a picture is flying into it", () => {
  /** A close as the viewer does it: the tile is held empty until the copy lands or the grid moves. */
  function close() {
    const release = holdAway("a");
    const flight = fly(spec);
    const stop = whileLanding(() => {
      flight.cancel();
      release();
    });
    const land = () => {
      stop();
      release();
      flight.end(false);
    };
    return { flight, land };
  }

  it("takes the copy away and fills the tile at once, without waiting a tick", () => {
    close();
    interruptLandings();
    expect(currentFlights()).toHaveLength(0);
    expect(isAway("a")).toBe(false);
    expect(hasLandings()).toBe(false);
  });

  it("settles every flight on the way there, each only once", () => {
    const first = vi.fn();
    const second = vi.fn();
    whileLanding(first);
    whileLanding(second);
    interruptLandings();
    interruptLandings();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("leaves one that has landed alone, with no fading copy behind it", () => {
    const { land } = close();
    land();
    expect(currentFlights()).toHaveLength(0);
    expect(isAway("a")).toBe(false);
    expect(hasLandings()).toBe(false);
  });
});

describe("flight geometry", () => {
  /** What the transforms show: the clip box and the picture in it, both as window rectangles. */
  function shown(from: typeof tile, to: typeof tile, progress: number) {
    const layout = flightLayout(from, to);
    const frame = flightFrame(from, to, layout, progress);
    const x = layout.box.left + layout.box.width / 2 + frame.x;
    const y = layout.box.top + layout.box.height / 2 + frame.y;
    const around = (width: number, height: number) => ({ left: x - width / 2, top: y - height / 2, width, height });
    return {
      box: around(layout.box.width * frame.scaleX, layout.box.height * frame.scaleY),
      picture: around(
        layout.picture.width * frame.scaleX * frame.pictureScaleX,
        layout.picture.height * frame.scaleY * frame.pictureScaleY,
      ),
    };
  }

  it.each([
    ["opening a wide photo", tile, full],
    ["closing a wide photo", full, tile],
    ["opening a tall photo", tile, { left: 50, top: 100, width: 300, height: 600 }],
    ["between two squares", tile, { left: 20, top: 90, width: 180, height: 180 }],
  ])("starts and ends exactly in place when %s", (_name, from, to) => {
    for (const [progress, expected] of [
      [0, from],
      [1, to],
    ] as const) {
      const { box } = shown(from, to, progress);
      for (const side of ["left", "top", "width", "height"] as const) expect(box[side]).toBeCloseTo(expected[side]);
    }
  });

  it("never squashes the picture and always fills the box with it", () => {
    for (const progress of [0, 0.25, 0.5, 0.75, 1, 1.04]) {
      const { box, picture } = shown(tile, full, progress);
      expect(picture.width / picture.height).toBeCloseTo(full.width / full.height);
      expect(picture.width).toBeGreaterThanOrEqual(box.width - 1e-6);
      expect(picture.height).toBeGreaterThanOrEqual(box.height - 1e-6);
    }
  });
});
