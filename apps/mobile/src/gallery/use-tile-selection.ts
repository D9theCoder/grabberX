import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BackHandler } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import { useSimultaneousGestures } from "react-native-gesture-handler";
import type { GridTile } from "@grabberx/shared/gallery/sections";
import { tileIds, toggleIds } from "@grabberx/shared/gallery/sections";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { fileOfTile } from "../core/library";
import type { AccountView } from "../core/library";
import { beginSweep, sweepTo, tileAt } from "../core/selection";
import type { Sweep } from "../core/selection";
import { NOTICE_SPACE } from "../ui/bars";
import { useHideTabs } from "../ui/tab-space";
import type { useGrid } from "./use-grid";
import { useSelectGesture } from "./use-select-gesture";

const NOTHING: ReadonlySet<string> = new Set();

/**
 * Per-tile subscription store so holding or drag-selecting a tile only redraws the tiles whose own state changed,
 * instead of invalidating FlashList's `renderRow` and redrawing every visible row on every pointer move.
 */
export interface TileSelectionStore {
  subscribe: (listener: () => void) => () => void;
  isSelected: (tile: GridTile) => boolean;
  isHolding: (index: number) => boolean;
}

interface MutableSelectionStore extends TileSelectionStore {
  setSelected: (selecting: boolean, selected: ReadonlySet<string>) => void;
  setHolding: (index: number | null) => void;
}

function createTileSelectionStore(): MutableSelectionStore {
  let active = false;
  let current = NOTHING;
  let heldIndex: number | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    isSelected(tile) {
      if (!active || current.size === 0) return false;
      for (const id of tileIds(tile)) {
        if (!current.has(id)) return false;
      }
      return true;
    },
    isHolding(index) {
      return heldIndex === index;
    },
    setSelected(selecting, selected) {
      if (active === selecting && current === selected) return;
      active = selecting;
      current = selected;
      notify();
    },
    setHolding(index) {
      if (heldIndex === index) return;
      heldIndex = index;
      notify();
    },
  };
}

/** Choosing tiles in a grid: what is chosen, the gesture that chooses, and the bar that takes the tab bar's place. */
export function useTileSelection({
  view,
  grid,
  topInset,
  bottomInset,
}: {
  view: AccountView | null;
  grid: ReturnType<typeof useGrid>;
  /** How much of the top and bottom of the list something floats over while not selecting. */
  topInset: number;
  bottomInset: number;
}) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(NOTHING);
  const store = useMemo(createTileSelectionStore, []);
  /** The video a longer hold is previewing. */
  const [preview, setPreview] = useState<OfflineIndexFile | null>(null);
  const [barHeight, setBarHeight] = useState(0);
  const sweep = useRef<Sweep | null>(null);
  /** The selection as it was when the last hold began, for a hold that turns out to be for a preview. */
  const held = useRef({ selecting: false, selected: NOTHING });
  const swept = useRef(-1);
  const tiles = useMemo(() => view?.sections.flatMap((section) => section.tiles) ?? [], [view]);

  useLayoutEffect(() => {
    store.setSelected(selecting, selected);
  }, [store, selecting, selected]);

  const stop = useCallback(() => {
    setSelecting(false);
    setSelected(NOTHING);
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!selecting) return;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        stop();
        return true;
      });
      return () => subscription.remove();
    }, [selecting, stop]),
  );

  // The action bar takes the tab bar's place while selecting.
  useHideTabs(selecting);

  // A file that left the view leaves the selection too.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const shown = new Set(view?.files.map((file) => file.id));
      const kept = [...current].filter((id) => shown.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [view]);

  const select = useSelectGesture({
    selecting,
    height: () => grid.scroll.current.height,
    topInset,
    tileAt: (x, y) => {
      const inGrid = grid.scroll.current.offset + y - grid.scroll.current.header;
      return inGrid < 0 ? null : tileAt(grid.rows, grid.tops, grid.metrics, x, inGrid);
    },
    onStart: (index) => {
      held.current = { selecting, selected };
      sweep.current = beginSweep(tiles, selected, selecting, index);
      swept.current = index;
      setSelecting(true);
      setSelected(sweepTo(tiles, sweep.current, index));
    },
    onSweep: (index) => {
      // The finger reports many times over one tile, and each selection change redraws the grid.
      if (!sweep.current || swept.current === index) return;
      swept.current = index;
      setSelected(sweepTo(tiles, sweep.current, index));
    },
    onHolding: store.setHolding,
    onPreview: (index) => {
      const tile = tiles[index];
      const file = view && tile ? fileOfTile(view, tile) : undefined;
      if (!file || file.kind !== "video") return false;
      setPreview(file);
      return true;
    },
    onPreviewEnd: (undo) => {
      // Lifted where it was held: the hold was for the preview, so select mode goes back to how it was.
      if (undo) {
        setSelecting(held.current.selecting);
        setSelected(held.current.selected);
      }
      setPreview(null);
    },
    scrollBy: (delta) => {
      // Clamped at the end too: past it the list stops and reports no scroll, so the offset would run on unchecked
      // and every tile found from it afterwards would be the wrong one.
      const end = grid.maxScroll(NOTICE_SPACE + (selecting ? barHeight : bottomInset));
      const offset = Math.max(0, Math.min(end, grid.scroll.current.offset + delta));
      if (offset === grid.scroll.current.offset) return;
      grid.scrollTo(offset);
    },
  });
  const gesture = useSimultaneousGestures(select.gesture, grid.pinch);

  return {
    selecting,
    selected,
    store: store as TileSelectionStore,
    preview,
    tiles,
    gesture,
    dragging: select.dragging,
    barHeight,
    onBarLayout: (event: LayoutChangeEvent) => setBarHeight(event.nativeEvent.layout.height),
    start: () => setSelecting(true),
    stop,
    selectAll: () => setSelected(new Set(view?.files.map((file) => file.id))),
    toggle: (ids: readonly string[]) => setSelected((current) => toggleIds(current, ids)),
    /** The finger lifting after a drag or a pinch must not also count as a tap. */
    justMoved: () => select.justDragged() || grid.justPinched(),
    /** What is chosen, in the grid's order. Worked out only while selecting: each is a pass over the whole view. */
    chosen: (): OfflineIndexFile[] =>
      view && selecting ? view.files.filter((file) => selected.has(file.id)).map((file) => view.source.get(file.id)!) : [],
    chosenTiles: () => (selecting ? tiles.filter((tile) => tileIds(tile).every((id) => selected.has(id))) : []),
  };
}
