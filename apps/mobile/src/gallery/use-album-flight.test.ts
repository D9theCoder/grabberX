import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../ui/apple-stack", () => ({ FADE_MOTION: {} }));
vi.mock("../ui/look", () => ({ useLook: () => ({ still: false }) }));
vi.mock("../ui/flight", () => import("../ui/flight-store"));
// One render of a hook: refs start fresh and effects run as it returns.
const effects = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (first: unknown) => [typeof first === "function" ? (first as () => unknown)() : first, () => {}],
  useEffect: (run: () => unknown) => void effects.push(run),
  useLayoutEffect: (run: () => unknown) => void effects.push(run),
}));

const { flyHome, liftOff, setAlbumHome, useAlbumFlight } = await import("./use-album-flight");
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

describe("useAlbumFlight", () => {
  const index = { name: "index" };
  const album = { name: "account/[name]" };

  /** Opens alice's album as the stack does: the album's first render still finds the stack without it. */
  function openAlbum(below: { name: string }[], overLibrary = true) {
    let state = { routes: below, index: below.length - 1 };
    const listeners = new Map<string, (event: { data: { closing: boolean } }) => void>();
    const navigation = {
      getState: () => state,
      setOptions: vi.fn(),
      addListener: (name: string, run: (event: { data: { closing: boolean } }) => void) => {
        listeners.set(name, run);
        return () => {};
      },
    };
    const grid = {
      scroll: { current: { header: 100, height: 800 } },
      hero: { find: async () => tile, findSync: () => tile },
    };
    const view = { source: new Map([[COVER, {}]]) };
    effects.length = 0;
    useAlbumFlight("alice", view as never, grid as never, navigation as never, 0, overLibrary);
    for (const run of effects) run();
    state = { routes: [...below, album], index: below.length };
    return { ended: () => listeners.get("transitionEnd")!({ data: { closing: false } }), closes: () => listeners.get("transitionStart")!({ data: { closing: true } }) };
  }
  const lift = () => liftOff({ folder: "alice", fileId: COVER, rect: place, source: { uri: "thumb" }, radius: 12, size: 160 });

  it("sends the cover into its tile although the stack doesn't hold the album yet as it is first drawn", async () => {
    library();
    lift();
    openAlbum([index]);
    await settle();
    expect(currentFlights()).toMatchObject([{ ending: false, pinned: { to: tile.rect } }]);
    currentFlights()[0]!.landed();
    await settle();
    expect([currentFlights(), isAway(COVER)]).toEqual([[], false]);
  });

  it("flies back into the cover however the album was opened, also before the way in is over", async () => {
    library();
    const slid = openAlbum([index]);
    slid.ended();
    slid.closes();
    expect(currentFlights()).toMatchObject([{ from: tile.rect }]);
    interruptLandings();

    lift();
    openAlbum([index]).closes();
    expect(currentFlights()).toMatchObject([{ from: tile.rect }]);
  });

  it("doesn't fly back where the covers aren't right under the album", () => {
    library();
    for (const opened of [openAlbum([index, { name: "updates" }]), openAlbum([index], false)]) {
      opened.ended();
      opened.closes();
      expect(currentFlights()).toEqual([]);
    }
  });
});
