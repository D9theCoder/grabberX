import type { ImageSource } from "expo-image";
import type { Rect } from "@/lib/motion-core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { APPLE_MOTION } from "../ui/apple-stack";
import type { StackNavigation } from "../ui/apple-stack";
import type { AccountView } from "../core/library";
import { holdAway, interruptLandings, pin, whileLanding } from "../ui/flight";
import type { PinnedFlight } from "../ui/flight";
import type { useGrid } from "./use-grid";

/**
 * An album opens out of its card: the cover picture travels into its tile while the album fades in around it. Going
 * back is the stack's slide, which a finger can drive, so no picture flies on the way out.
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
// Albums that open around a flying cover: the stack fades them in from their first frame, then slides as usual.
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

/** The fade is for the way in only: from here on the album slides, and its swipe back works as on every screen. */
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

/**
 * The album's half of the cover's journey, out of the tapped card on the way in. An album opened any other way slides
 * in as every screen does.
 *
 * Returns whether the screen is in place and the stack's own slide, and with it the swipe back, is in charge.
 */
export function useAlbumFlight(folder: string, view: AccountView | null, grid: ReturnType<typeof useGrid>, navigation: StackNavigation): boolean {
  const from = useRef<Handoff | null | undefined>(undefined);
  const [flying] = useState(() => opensWithFlight(folder));
  const [settled, setSettled] = useState(!flying);

  // The stack has faded this album in since its first frame (see the Library's stack); once it is there, it slides.
  useLayoutEffect(() => {
    if (!flying) return;
    return navigation.addListener("transitionEnd", (event) => {
      if (event.data.closing) return;
      settleMotion(folder);
      navigation.setOptions(APPLE_MOTION);
      setSettled(true);
    });
  }, []);

  useLayoutEffect(() => {
    // Read once: the note is gone after the first look.
    if (from.current === undefined) from.current = takeOpen(folder);
    const start = from.current;
    if (!start) return;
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

  // The screen is about to slide away, and a picture in the air would stay behind in the window.
  useEffect(() => {
    const stops = [
      navigation.addListener("gestureStart", () => interruptLandings()),
      navigation.addListener("transitionStart", (event) => {
        if (event.data.closing) interruptLandings();
      }),
    ];
    return () => stops.forEach((stop) => stop());
  }, [navigation]);

  return settled;
}
