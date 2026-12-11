import type { Rect } from "@/lib/motion-core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { APPLE_MOTION, FADE_MOTION } from "../ui/apple-stack";
import type { StackNavigation } from "../ui/apple-stack";
import type { AccountView } from "../core/library";
import { useLibrary } from "../state/library-context";
import { fly, holdAway, interruptLandings, whileLanding } from "../ui/flight";
import type { Flight } from "../ui/flight";
import { useShape } from "../ui/theme";
import { thumbOf } from "./thumb";
import type { useGrid } from "./use-grid";

/**
 * An album opens out of its card: the cover picture travels into its tile while the album fades in around it. Going
 * back is the stack's slide, which a finger can drive, so no picture flies on the way out. One screen leaves a note for
 * the other here.
 */

const FRESH_MS = 2000;

export interface Handoff {
  folder: string;
  /** The file the cover shows, which is also a tile of the album. */
  fileId: string;
  /** Where the picture is now, in the window. */
  rect: Rect;
  at: number;
}

let opening: Handoff | null = null;

const fresh = (handoff: Handoff | null) => (handoff && Date.now() - handoff.at <= FRESH_MS ? handoff : null);

export function rememberOpen(folder: string, fileId: string, rect: Rect) {
  opening = { folder, fileId, rect, at: Date.now() };
}

/** Whether a cover is about to fly into this album, without taking the note. */
function peekOpen(folder: string): boolean {
  return fresh(opening)?.folder === folder;
}

export function takeOpen(folder: string): Handoff | null {
  const found = fresh(opening);
  opening = null;
  return found?.folder === folder ? found : null;
}

const FIND_FRAMES = 12;

/**
 * The album's half of the cover's journey, out of the tapped card on the way in. An album opened any other way slides
 * in as every screen does.
 *
 * Returns whether the screen is in place and the stack's own slide, and with it the swipe back, is in charge.
 */
export function useAlbumFlight(folder: string, view: AccountView | null, grid: ReturnType<typeof useGrid>, navigation: StackNavigation): boolean {
  const { session, sync, problem } = useLibrary();
  const shape = useShape();
  const from = useRef<Handoff | null | undefined>(undefined);
  const [flying] = useState(() => peekOpen(folder));
  const [settled, setSettled] = useState(!flying);

  // The fade only lasts for the way in: a slide with a finger on it takes over once the album is there.
  useLayoutEffect(() => {
    if (!flying) return;
    navigation.setOptions(FADE_MOTION);
    return navigation.addListener("transitionEnd", (event) => {
      if (event.data.closing) return;
      navigation.setOptions(APPLE_MOTION);
      setSettled(true);
    });
  }, []);

  useLayoutEffect(() => {
    // Read once: the note is gone after the first look.
    if (from.current === undefined) from.current = takeOpen(folder);
    const start = from.current;
    const file = start ? view?.source.get(start.fileId) : undefined;
    if (!start || !file || !session) return;
    const release = holdAway(start.fileId);
    let flight: Flight | null = null;
    let cancelled = false;
    const abort = () => {
      cancelled = true;
      flight?.cancel();
      release();
    };
    // A touch on the grid may move the tile the cover is heading for.
    const stop = whileLanding(abort);
    void (async () => {
      try {
        let found = null;
        // The grid needs a few frames to lay out before its tiles can be found.
        for (let frame = 0; frame < FIND_FRAMES && !found && !cancelled; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (!cancelled && grid.scroll.current.header > 0) found = await grid.hero.find(start.fileId, false);
        }
        if (cancelled || !found) return;
        const source = thumbOf(file, session, sync, problem?.kind === "unreachable");
        flight = fly({ source, from: start.rect, to: found.rect, radiusFrom: shape.cover });
        await flight.landed;
        if (cancelled) return;
        release();
        flight.end(false);
      } finally {
        stop();
        release();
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
