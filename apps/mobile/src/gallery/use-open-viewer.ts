import { useCallback, useEffect, useRef, useState } from "react";
import { pruneSections, viewerFiles } from "@grabberx/shared/gallery/sections";
import type { AccountView } from "../core/library";
import { useShare } from "../state/share";

/** The viewer a grid has open. It keeps the files it opened with. */
export function useOpenViewer() {
  const [open, setOpen] = useState<{ view: AccountView; index: number; visit: number; generation: number } | null>(null);
  // A tile tapped while the last viewer is still leaving gets a viewer of its own.
  const visits = useRef(0);
  const close = useCallback(() => setOpen(null), []);
  // A share goes to the Download tab, which the viewer would cover.
  const shared = useShare();
  useEffect(() => {
    if (shared !== null) setOpen(null);
  }, [shared]);

  /** Opens the file a tile of `view` shows. */
  function show(view: AccountView, tile: number) {
    const index = view.files.findIndex((candidate) => candidate.tile === tile);
    if (index >= 0) setOpen({ view, index, visit: ++visits.current, generation: 0 });
  }

  /** The viewer moves on to the file after the one deleted, or closes when none are left. */
  function afterDelete(index: number, ids: Set<string>) {
    setOpen((current) => {
      if (!current) return null;
      const sections = pruneSections(current.view.sections, ids);
      const files = viewerFiles(sections);
      if (files.length === 0) return null;
      return { view: { ...current.view, sections, files }, index: Math.min(index, files.length - 1), visit: current.visit, generation: current.generation + 1 };
    });
  }

  return { open, show, close, afterDelete };
}
