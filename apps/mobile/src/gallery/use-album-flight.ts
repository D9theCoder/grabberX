import type { ImageSource } from "expo-image";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { useEffect, useLayoutEffect, useRef } from "react";
import { FADE_MOTION } from "../ui/apple-stack";
import type { StackNavigation } from "../ui/apple-stack";
import type { AccountView } from "../core/library";
import { holdAway, interruptLandings, pin, whileLanding } from "../ui/flight";
import type { PinnedFlight } from "../ui/flight";
import { useLook } from "../ui/look";
import type { useGrid } from "./use-grid";

/**
 * An album opens out of its card: the cover picture travels into its tile while the album fades in around it. Going
 * back is the same the other way round: the tile travels into the cover while the album fades off the Library.
 *
 * As the PC's `flyPictures` does, the copy is made at the tap, exactly over the cover, and the cover is taken away
 * only once the copy covers it. The copy waits there while the album lays out, then flies; the tile shows again under
 * it, and the copy goes a couple of frames later, once the tile has been drawn. No frame shows a hole or a double.
 */

const FRESH_MS = 2000;
/** Frames the copy waits for before taking the cover's place, and before leaving the tile's. */
const SETTLE_FRAMES = 2;

export interface Handoff {
  folder: string;
  /** The file the cover shows, which is also a tile of the album. */
  fileId: string;
  flight: PinnedFlight;
  /** Gives the cover (and the tile, which shares its key) back. Safe to call more than once. */
  release: () => void;
  at: number;
}

let opening: Handoff | null = null;
// Albums that open around a flying cover: the stack fades them in from their first frame. Any other slides in.
const fading = new Map<string, number>();

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function frames(count: number) {
  for (let frame = 0; frame < count; frame++) await nextFrame();
}
/** Whether the album about to open is one a cover flies into, so the stack fades it in from its first frame. */
export function opensWithFlight(folder: string): boolean {
  const at = fading.get(folder);
  return at !== undefined && Date.now() - at <= FRESH_MS;
}

/** The way in is over: an album of this name that is opened again without a cover slides in, as every screen does. */
function settleMotion(folder: string) {
  fading.delete(folder);
}

function abandon(note: Handoff) {
  if (opening === note) opening = null;
  settleMotion(note.folder);
  note.flight.end(true);
  note.release();
}

/**
 * The Library's half, at the tap: a copy of the cover is laid exactly over it (`rect`, where it is drawn now, in the
 * window), and the cover is hidden under it a couple of frames later. Nothing else flies until the album says where.
 */
export function liftOff({
  folder,
  fileId,
  rect,
  source,
  radius,
  size,
}: {
  folder: string;
  fileId: string;
  rect: Rect;
  source: ImageSource;
  radius: number;
  /** The largest the picture may be on either end, so the copy is laid out at that size and only ever shrinks. */
  size: number;
}): void {
  if (opening) abandon(opening);
  const flight = pin({ source, placeholder: source, from: rect, radiusFrom: radius, size: Math.max(size, rect.width, rect.height) });
  let hold: (() => void) | null = null;
  let released = false;
  const release = () => {
    released = true;
    hold?.();
    hold = null;
  };
  const note: Handoff = { folder, fileId, flight, release, at: Date.now() };
  opening = note;
  fading.set(folder, note.at);
  void frames(SETTLE_FRAMES).then(() => {
    if (!released) hold = holdAway(fileId);
  });
  // An album that never claimed it (it did not open) gives the cover back.
  setTimeout(() => {
    if (opening === note) abandon(note);
  }, FRESH_MS);
}

function takeOpen(folder: string): Handoff | null {
  const found = opening;
  if (!found || found.folder !== folder || Date.now() - found.at > FRESH_MS) return null;
  opening = null;
  return found;
}

const FIND_FRAMES = 12;

/** The Library's covers, for an album on its way back to one. */
export interface AlbumHome {
  /** The cover of an album, or null when it has none. `size` is the largest it is drawn. */
  cover: (folder: string) => { fileId: string; source: ImageSource; radius: number; size: number } | null;
  /** Where that cover is in the window. Null when it isn't in sight: the picture has nowhere to go then. */
  find: (folder: string) => Promise<Rect | null>;
}

export type AlbumScope = "library" | "offline";

const homes = new Map<AlbumScope, AlbumHome>();
let homebound: (() => void) | null = null;
let grounded: string | null = null;

/** For the Library or Offline tab while it is there: where the pictures of closing albums go. */
export function useAlbumHome(current: AlbumHome, scope: AlbumScope = "library"): void {
  const latest = useRef(current);
  latest.current = current;
  useEffect(() => {
    return setAlbumHome({ cover: (folder) => latest.current.cover(folder), find: (folder) => latest.current.find(folder) }, scope);
  }, [scope]);
}

export function setAlbumHome(own: AlbumHome, scope: AlbumScope = "library"): () => void {
  homes.set(scope, own);
  return () => {
    if (homes.get(scope) === own) homes.delete(scope);
  };
}

/** The album is closing because its folder is gone, so its picture has no cover to go to. */
export function leaveWithoutFlight(folder: string): void {
  grounded = folder;
}

/**
 * The way back, as the album begins to close: a copy is laid over its tile, waits until the Library under
 * the fading album says where the cover is, and flies there. It belongs to no screen, as the album goes meanwhile.
 * Without the tile or the cover in sight the album only fades.
 */
export function flyHome(folder: string, tile: { rect: Rect; key: string } | null | undefined, scope: AlbumScope = "library"): void {
  homebound?.();
  homebound = null;
  const home = homes.get(scope);
  const cover = home?.cover(folder);
  if (!home || !cover || !tile) return;
  const { find } = home;
  const flight = pin({ source: cover.source, placeholder: cover.source, from: tile.rect, size: Math.max(tile.rect.width, cover.size) });
  const holds: (() => void)[] = [];
  let over = false;
  /** Gives the cover back, and takes the copy off it: at once, or fading where it could not land. */
  const finish = (fade: boolean) => {
    if (over) return;
    over = true;
    stop();
    if (homebound === abort) homebound = null;
    for (const release of holds) release();
    if (fade) flight.end(true);
    else flight.cancel();
  };
  const abort = () => finish(false);
  // A touch on the Library may move the cover the picture is heading for.
  const stop = whileLanding(abort);
  homebound = abort;
  void (async () => {
    await frames(SETTLE_FRAMES);
    if (over) return;
    // The tile is under the copy by now, and the cover under the album.
    for (const key of new Set([tile.key, cover.fileId])) holds.push(holdAway(key));
    let rect: Rect | null = null;
    for (let frame = 0; frame < FIND_FRAMES && !rect && !over; frame++) {
      rect = await find(folder);
      if (!rect) await nextFrame();
    }
    if (over) return;
    if (!rect) return finish(true);
    flight.go(rect, cover.radius);
    await flight.landed;
    if (over) return;
    // As on the way in: the cover shows again under the copy, which leaves once it has been drawn.
    for (const release of holds.splice(0)) release();
    await frames(SETTLE_FRAMES);
    finish(false);
  })();
}

/**
 * The album's half of both journeys: out of the tapped card on the way in, and from its tile on the way back. An album
 * opened any other way slides in as every screen does, and still goes back into its cover. Only where the Library's
 * covers are right under it (`overLibrary`, and nothing between them); anywhere else it slides both ways.
 */
export function useAlbumFlight(
  folder: string,
  view: AccountView | null,
  grid: ReturnType<typeof useGrid>,
  navigation: StackNavigation,
  topInset: number,
  overLibrary: boolean,
  scope: AlbumScope = "library",
): void {
  /**
   * Whether the covers are right under this album. A cover that flew here says so; otherwise the stack is asked once the
   * way in is over. Never while rendering: the stack doesn't hold a screen yet as it is first drawn. By the time the
   * album closes, its own route may be gone from it again.
   */
  const flies = useRef(false);
  const from = useRef<Handoff | null | undefined>(undefined);
  const { still } = useLook();
  const latest = useRef({ folder, grid, topInset, still, scope });
  latest.current = { folder, grid, topInset, still, scope };

  // However it came in, it fades on the way out. That is settled while nothing moves: a closing screen keeps the
  // options it had.
  useLayoutEffect(
    () =>
      navigation.addListener("transitionEnd", (event) => {
        if (event.data.closing) return;
        const { folder, grid, scope } = latest.current;
        settleMotion(folder);
        const { routes, index } = navigation.getState();
        flies.current ||= overLibrary && routes[index - 1]?.name === "index";
        if (!flies.current) return;
        navigation.setOptions(FADE_MOTION);
        // Finds out where the grid is in the window, which the way back has no time to ask.
        const cover = homes.get(scope)?.cover(folder);
        if (cover) void grid.hero.find(cover.fileId, false);
      }),
    [navigation, overLibrary],
  );

  useLayoutEffect(() => {
    // Read once: the note is gone after the first look.
    if (from.current === undefined) from.current = overLibrary ? takeOpen(folder) : null;
    const start = from.current;
    if (!start) return;
    flies.current = true;
    const file = view?.source.get(start.fileId);
    if (!file) {
      abandon(start);
      return;
    }
    let cancelled = false;
    const abort = () => {
      if (cancelled) return;
      cancelled = true;
      start.flight.cancel();
      start.release();
    };
    // A touch on the grid may move the tile the cover is heading for.
    const stop = whileLanding(abort);
    void (async () => {
      try {
        let found = null;
        // The grid needs a few frames to lay out before its tiles can be found; until then the copy waits in place.
        for (let frame = 0; frame < FIND_FRAMES && !found && !cancelled; frame++) {
          await nextFrame();
          if (!cancelled && grid.scroll.current.header > 0) found = await grid.hero.find(start.fileId, false);
        }
        if (cancelled) return;
        if (!found) {
          start.flight.end(true);
          start.release();
          return;
        }
        start.flight.go(found.rect, 0);
        await start.flight.landed;
        if (cancelled) return;
        // The tile comes back under the copy, and the copy leaves once the tile has been drawn.
        start.release();
        await frames(SETTLE_FRAMES);
        if (!cancelled) start.flight.end(false);
      } finally {
        stop();
      }
    })();
    return () => {
      stop();
      abort();
    };
  }, []);

  // The screen is about to go, and its tiles are still where they were.
  useEffect(
    () =>
      navigation.addListener("transitionStart", (event) => {
        if (!event.data.closing) return;
        // A picture still on its way in would stay behind in the window.
        interruptLandings();
        const { folder, grid, topInset, still, scope } = latest.current;
        const gone = grounded === folder;
        grounded = null;
        if (still || gone || !flies.current) return;
        const cover = homes.get(scope)?.cover(folder);
        const tile = cover ? grid.hero.findSync(cover.fileId) : null;
        // One mostly under the header would jump out from behind it.
        const middle = tile ? tile.rect.top + tile.rect.height / 2 : 0;
        flyHome(folder, tile && middle > topInset && middle < grid.scroll.current.height ? tile : null, scope);
      }),
    [navigation],
  );
}
