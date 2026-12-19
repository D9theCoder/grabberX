import { useCallback } from "react";
import type { AccountView } from "../core/library";
import { useMedia } from "../state/library-context";
import { prepare } from "../state/media-ready";
import { copyFor } from "./thumb";

/** For a finger going down on a tile: the file starts loading before the finger comes up. */
export function usePrepareTile(view: AccountView | null): (tile: number) => void {
  const { session, sync, away } = useMedia();
  return useCallback(
    (tile: number) => {
      // The one a tap on this tile opens.
      const entry = view?.files.find((candidate) => candidate.tile === tile);
      const file = entry && view?.source.get(entry.id);
      if (session && file) prepare(session, file, copyFor(sync, file), away);
    },
    [view, session, sync, away],
  );
}
