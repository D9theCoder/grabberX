import type { Rect } from "@/lib/motion-core";
import { useEffect, useLayoutEffect, useRef } from "react";
import { albumCards } from "../core/library";
import type { AccountView } from "../core/library";
import { useLibrary } from "../state/library-context";
import { fly, holdAway, whileLanding } from "../ui/flight";
import type { Flight } from "../ui/flight";
import { useShape } from "../ui/theme";
import { thumbOf } from "./thumb";
import type { useGrid } from "./use-grid";

/**
 * An album opens out of its card: the cover picture travels into its tile while the album fades in around it, and
 * travels back to the card on the way out. One screen leaves a note for the other here.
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
let leaving: Handoff | null = null;

const fresh = (handoff: Handoff | null) => (handoff && Date.now() - handoff.at <= FRESH_MS ? handoff : null);

export function rememberOpen(folder: string, fileId: string, rect: Rect) {
  opening = { folder, fileId, rect, at: Date.now() };
}

export function takeOpen(folder: string): Handoff | null {
  const found = fresh(opening);
  opening = null;
  return found?.folder === folder ? found : null;
}

export function rememberLeave(folder: string, fileId: string, rect: Rect) {
  leaving = { folder, fileId, rect, at: Date.now() };
}

export function takeLeave(): Handoff | null {
  const found = fresh(leaving);
  leaving = null;
  return found;
}

const FIND_FRAMES = 12;

/** The album's half of the cover's journey: out of the tapped card on the way in, back to it on the way out. */
export function useAlbumFlight(
  folder: string,
  view: AccountView | null,
  grid: ReturnType<typeof useGrid>,
  navigation: { addListener: (type: "beforeRemove", listener: () => void) => () => void },
) {
  const { session, sync, listing, problem } = useLibrary();
  const shape = useShape();
  const from = useRef<Handoff | null | undefined>(undefined);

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

  const leave = useRef(() => {});
  leave.current = () => {
    const cover = listing ? albumCards(listing).find((card) => card.folder === folder)?.cover : undefined;
    const tile = cover ? grid.locate(cover.id) : null;
    if (cover && tile) rememberLeave(folder, cover.id, tile);
  };
  useEffect(() => navigation.addListener("beforeRemove", () => leave.current()), [navigation]);
}
