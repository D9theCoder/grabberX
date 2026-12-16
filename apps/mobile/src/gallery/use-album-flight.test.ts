import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ui/apple-stack", () => ({ FADE_MOTION: {} }));
vi.mock("../ui/look", () => ({ useLook: () => ({ still: false }) }));
vi.mock("../ui/flight", () => import("../ui/flight-store"));

const { flyHome, setAlbumHome } = await import("./use-album-flight");
const { currentFlights, interruptLandings, isAway, removeFlight } = await import("../ui/flight-store");

const COVER = "alice/Image/1.jpg";
const tile = { rect: { left: 0, top: 200, width: 120, height: 120 }, key: COVER };
const place = { left: 16, top: 300, width: 160, height: 160 };
const cover = { fileId: COVER, source: { uri: "thumb" }, radius: 12, size: 160 };
const settle = () => vi.advanceTimersByTimeAsync(200);

let leave = () => {};
const library = (find: () => Promise<typeof place | null> = async () => place) => {
  leave = setAlbumHome({ cover: (folder) => (folder === "alice" ? cover : null), find });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 16));
});
afterEach(() => {
  interruptLandings();
  for (const flight of currentFlights()) removeFlight(flight.id);
  leave();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("flyHome", () => {
  it("carries the tile into the cover, which stays hidden until the picture has landed on it", async () => {
    library();
    flyHome("alice", tile);
    expect(currentFlights()).toMatchObject([{ from: tile.rect, pinned: { size: 160, to: null } }]);
    expect(isAway(COVER)).toBe(false);
    await settle();
    const [flight] = currentFlights();
    expect(flight).toMatchObject({ radiusTo: 12, pinned: { to: place } });
    expect(isAway(COVER)).toBe(true);
    flight!.landed();
    await settle();
    expect([currentFlights(), isAway(COVER)]).toEqual([[], false]);
  });

  it("only fades when the tile or the cover isn't in sight", async () => {
    library(async () => null);
    flyHome("alice", null);
    flyHome("bob", tile);
    expect(currentFlights()).toEqual([]);
    flyHome("alice", tile);
    await vi.advanceTimersByTimeAsync(1000);
    expect(currentFlights()).toMatchObject([{ ending: true, pinned: { to: null } }]);
    expect(isAway(COVER)).toBe(false);
  });

  it("gives the cover back at once when the Library is touched, or another album closes", async () => {
    library();
    flyHome("alice", tile);
    await settle();
    interruptLandings();
    await settle();
    expect([currentFlights(), isAway(COVER)]).toEqual([[], false]);

    flyHome("alice", tile);
    await settle();
    flyHome("alice", tile);
    expect(currentFlights()).toHaveLength(1);
    expect(isAway(COVER)).toBe(false);
  });
});
