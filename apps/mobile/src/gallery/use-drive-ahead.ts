/**
 * Away from the PC, fetches the previews of an album's tiles from Google Drive before they scroll into sight (ADR-37):
 * the next screens first, then the rest of the album, on any network and in Battery Saver too, so scrolling never waits.
 */
import { useCallback, useEffect, useRef } from "react";
import { thumbsAhead } from "../core/drive-ahead";
import { driveCopyOf } from "../core/drive-files";
import { fileOfTile } from "../core/library";
import type { AccountView } from "../core/library";
import { phoneCopyOf } from "../core/phone-files";
import { prefetchDriveThumbs } from "../../modules/drive-viewer";
import { useMedia } from "../state/library-context";
import type { useGrid } from "./use-grid";

/** Screens ahead in the direction of the scroll, fetched before the rest of the album. */
const SCREENS_AHEAD = 3;
/**
 * The most previews of one album fetched ahead: about 400 MB, inside the 512 MB the phone keeps, so what is fetched
 * last doesn't push out what was fetched first (`Drive.kt`).
 */
const WHOLE_LIMIT = 15_000;
/** A scroll asks again at most this often. */
const EVERY_MS = 250;

type Grid = ReturnType<typeof useGrid>;

export function useDriveAhead(grid: Grid, view: AccountView | null): () => void {
  const { away, thumbs } = useMedia();
  const last = useRef({ key: "", offset: 0, direction: 1 as -1 | 1, at: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ grid, view, away, thumbs });
  latest.current = { grid, view, away, thumbs };

  const ask = useCallback(() => {
    timer.current = null;
    const { grid, view, away, thumbs } = latest.current;
    if (!away || !view) return;
    const { offset, header, height } = grid.scroll.current;
    if (height <= 0) return;
    const was = last.current;
    const direction: -1 | 1 = offset === was.offset ? was.direction : offset > was.offset ? 1 : -1;
    const uris = thumbsAhead(
      { rows: grid.rows, tops: grid.tops, from: offset - header, height, direction, screens: SCREENS_AHEAD, whole: true, limit: WHOLE_LIMIT },
      (tile) => {
        const file = fileOfTile(view, tile);
        // A copy kept on the phone already has its picture here.
        if (!file || phoneCopyOf(file.id) || thumbs?.thumbUri(file)) return null;
        return driveCopyOf(file.id)?.thumb ?? null;
      },
    );
    // Asked again only when that changes what comes first, or how far it reaches.
    const key = `${uris.length}|${uris[0] ?? ""}|${uris.at(-1) ?? ""}`;
    last.current = { key, offset, direction, at: Date.now() };
    if (key === was.key) return;
    void prefetchDriveThumbs(uris);
  }, []);

  const onScroll = useCallback(() => {
    if (!latest.current.away || timer.current) return;
    const wait = Math.max(0, EVERY_MS - (Date.now() - last.current.at));
    timer.current = setTimeout(ask, wait);
  }, [ask]);

  // At the start, and whenever what the album holds, its layout or where its pictures come from changes.
  useEffect(() => {
    if (!away) return;
    last.current.key = "";
    onScroll();
  }, [away, view, grid.rows, grid.tops, onScroll]);

  // Leaving the album, or coming back within reach of the PC, drops what was still to be fetched.
  useEffect(() => {
    if (!away) return;
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      last.current.key = "";
      void prefetchDriveThumbs([]);
    };
  }, [away]);

  return onScroll;
}
