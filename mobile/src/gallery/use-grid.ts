/**
 * The geometry of a photo grid and what moves in it: where each tile is (for the viewer to fly out of and back
 * into), and a pinch that changes how many go across.
 */
import type { FlashListRef } from "@shopify/flash-list";
import * as Haptics from "expo-haptics";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ViewInstance } from "react-native";
import { usePinchGesture } from "react-native-gesture-handler";
import { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { fileIdOf } from "@/components/gallery/sections";
import { clamp, rubberBand } from "@/lib/motion-core";
import type { Rect } from "@/lib/motion-core";
import { COLUMN_CHOICES, gridRows } from "../core/library";
import type { AccountView, Columns, GridRow } from "../core/library";
import { rowTops, tileAt } from "../core/selection";
import { windowRect } from "../ui/flight";
import { useLook } from "../ui/look";
import { SPRING } from "../ui/motion";
import { GAP, MONTH_HEIGHT, tileSize } from "./tile";
import type { ViewerHero } from "./viewer";

const PINCH_STEP = 1.3;
const PINCH_COMMIT = 1.12;
const AFTER_PINCH_MS = 400;
// A column change from the menu starts no further than this from its final size, so the edges never open up much.
const SETTLE_FROM = 0.15;

interface Layout {
  view: AccountView | null;
  columns: number;
  size: number;
  rows: GridRow[];
  rowOfTile: number[];
  tops: number[];
}

/** Where a tile is inside the grid, measured from its first row. */
function spotOf({ rows, rowOfTile, tops, size }: Layout, index: number) {
  const at = rowOfTile[index];
  const row = at === undefined ? undefined : rows[at];
  if (at === undefined || row?.type !== "tiles") return null;
  const column = row.tiles.findIndex((entry) => entry.index === index);
  if (column < 0) return null;
  return { left: column * (size + GAP), top: tops[at]!, tile: row.tiles[column]!.tile };
}

/** Where the part of a picture at (x, y) in one layout of the grid is in another. */
function carried(before: Layout, now: Layout, x: number, y: number): { x: number; y: number } | null {
  const metrics = { columns: before.columns, tile: before.size, gap: GAP, monthHeight: MONTH_HEIGHT };
  // Above the first row is the screen's title, which should stay where it is.
  const index = y < 0 ? null : tileAt(before.rows, before.tops, metrics, x, y);
  const was = index === null ? null : spotOf(before, index);
  const is = index === null ? null : spotOf(now, index);
  if (!was || !is) return null;
  return {
    x: is.left + clamp((x - was.left) / before.size, 0, 1) * now.size,
    y: is.top + clamp((y - was.top) / before.size, 0, 1) * now.size,
  };
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export function useGrid({
  view,
  columns,
  width,
  topInset,
  bottomInset,
  onColumns,
}: {
  view: AccountView | null;
  columns: number;
  width: number;
  /** How much of the top and bottom of the list something floats over. */
  topInset: number;
  bottomInset: number;
  /** Without it a pinch does nothing. */
  onColumns?: (columns: Columns) => void;
}) {
  const { glass } = useLook();
  const size = tileSize(width, columns);
  const grid = useMemo(() => gridRows(view?.sections ?? [], columns), [view, columns]);
  const metrics = useMemo(() => ({ columns, tile: size, gap: GAP, monthHeight: MONTH_HEIGHT }), [columns, size]);
  const tops = useMemo(() => rowTops(grid.rows, metrics), [grid, metrics]);
  const layout = useMemo<Layout>(
    () => ({ view, columns, size, rows: grid.rows, rowOfTile: grid.rowOfTile, tops }),
    [view, columns, size, grid, tops],
  );

  const list = useRef<FlashListRef<GridRow>>(null);
  const container = useRef<ViewInstance>(null);
  const box = useRef<Rect | null>(null);
  const scroll = useRef({ offset: 0, header: 0, height: 0 });
  // Classic keeps the month title at the top of the list, over the tiles. In Liquid Glass it scrolls with them.
  const pinned = glass ? 0 : MONTH_HEIGHT;
  const latest = useRef({ layout, width, topInset, bottomInset, pinned, onColumns });
  latest.current = { layout, width, topInset, bottomInset, pinned, onColumns };

  const hero = useMemo<ViewerHero>(() => {
    function tileOf(fileId: string) {
      const now = latest.current.layout;
      const index = now.view?.files.find((file) => file.id === fileId)?.tile;
      const spot = index === undefined ? null : spotOf(now, index);
      return spot ? { ...spot, size: now.size } : null;
    }
    const onScreen = (top: number) => scroll.current.header + top - scroll.current.offset;

    const findSync: ViewerHero["findSync"] = (fileId) => {
      const found = tileOf(fileId);
      if (!found) return null;
      const origin = box.current;
      if (!origin) return undefined;
      const y = onScreen(found.top);
      if (y + found.size < 0 || y > scroll.current.height) return null;
      return {
        rect: { left: origin.left + found.left, top: origin.top + y, width: found.size, height: found.size },
        key: fileIdOf(found.tile.account, found.tile.post.items[0]!.path),
      };
    };

    return {
      findSync,
      find: async (fileId, reveal) => {
        const found = tileOf(fileId);
        if (!found) return null;
        const { topInset: top, bottomInset: bottom, pinned: title } = latest.current;
        const y = onScreen(found.top);
        if (reveal && (y < top + title || y + found.size > scroll.current.height - bottom)) {
          const offset = Math.max(0, scroll.current.header + found.top - (scroll.current.height - found.size) / 2);
          list.current?.scrollToOffset({ offset, animated: false });
          await nextFrame();
          await nextFrame();
        }
        const origin = await windowRect(container.current);
        if (!origin) return null;
        box.current = origin;
        return findSync(fileId) ?? null;
      },
    };
  }, []);

  // The pinch scales the whole grid as one layer, around a point, and `settle` eases a new layout into place.
  const scale = useSharedValue(1);
  const settle = useSharedValue(1);
  const shiftX = useSharedValue(0);
  const shiftY = useSharedValue(0);
  const originX = useSharedValue(0);
  const originY = useSharedValue(0);
  const fingerX = useSharedValue(0);
  const fingerY = useSharedValue(0);
  const base = useSharedValue(1);
  const across = useSharedValue(columns);
  // A new column count has been asked for and isn't on screen yet.
  const waiting = useSharedValue(false);
  const [pinching, setPinching] = useState(false);
  const pinchedAt = useRef(0);
  // Where a pinch left the grid, so the new layout can start from there.
  const released = useRef<{ scale: number; x: number; y: number } | null>(null);

  function commit(next: Columns, left: number, x: number, y: number) {
    released.current = { scale: left, x, y };
    void Haptics.selectionAsync().catch(() => {});
    latest.current.onColumns?.(next);
  }
  function holdScroll(on: boolean) {
    pinchedAt.current = Date.now();
    setPinching(on);
  }
  /** The column count a pinch by this much leads to, or null at either end. Spreading shows fewer, larger tiles. */
  function after(current: number, ratio: number): Columns | null {
    "worklet";
    const at = COLUMN_CHOICES.indexOf(current as Columns);
    return COLUMN_CHOICES[ratio > 1 ? at - 1 : at + 1] ?? null;
  }

  const pinch = usePinchGesture({
    enabled: Boolean(onColumns),
    onActivate: (event) => {
      base.value = 1;
      waiting.value = false;
      scale.value = 1;
      settle.value = 1;
      shiftX.value = 0;
      shiftY.value = 0;
      originX.value = fingerX.value = event.focalX;
      originY.value = fingerY.value = event.focalY;
      scheduleOnRN(holdScroll, true);
    },
    onUpdate: (event) => {
      // The old layout holds still until the new one replaces it.
      if (waiting.value) return;
      const ratio = event.scale / base.value;
      const next = after(across.value, ratio);
      if (next !== null && (ratio >= PINCH_STEP || ratio <= 1 / PINCH_STEP)) {
        base.value = event.scale;
        across.value = next;
        waiting.value = true;
        scale.value = clamp(ratio, 0.75, 1.4);
        scheduleOnRN(commit, next, scale.value, fingerX.value, fingerY.value);
        return;
      }
      scale.value = next !== null ? clamp(ratio, 0.75, 1.4) : 1 + Math.sign(ratio - 1) * rubberBand(Math.abs(ratio - 1), 0.3);
    },
    onDeactivate: () => {
      if (!waiting.value) {
        const next = after(across.value, scale.value);
        if (next !== null && (scale.value >= PINCH_COMMIT || scale.value <= 1 / PINCH_COMMIT)) {
          across.value = next;
          waiting.value = true;
          scheduleOnRN(commit, next, scale.value, fingerX.value, fingerY.value);
        } else {
          scale.value = withSpring(1, SPRING.release);
        }
      }
      scheduleOnRN(holdScroll, false);
    },
  });
  const pinchStyle = useAnimatedStyle(() => ({
    transformOrigin: [originX.value, originY.value, 0],
    transform: [{ translateX: shiftX.value }, { translateY: shiftY.value }, { scale: scale.value * settle.value }],
  }));

  /** Where a file's tile is on screen now, without moving anything. Null when it isn't in sight. */
  const locate = (fileId: string): Rect | null => hero.findSync(fileId)?.rect ?? null;

  /**
   * Starts a new layout where the old one was on screen and lets it settle, as one layer: moving each tile there
   * by itself costs a copy of every picture.
   */
  function reflow(before: Layout, now: Layout) {
    const { header, height, offset: was } = scroll.current;
    const pinched = released.current;
    released.current = null;

    // The part of the picture under the fingers stays under them.
    const point = pinched ? carried(before, now, pinched.x, was + pinched.y - header) : null;
    const wanted = point && pinched ? header + point.y - pinched.y : was;
    const last = now.tops.at(-1) ?? 0;
    const offset = clamp(wanted, 0, Math.max(0, header + last + now.size + latest.current.bottomInset - height));
    if (offset !== was) {
      scroll.current.offset = offset;
      list.current?.scrollToOffset({ offset, animated: false });
    }
    scale.value = 1;
    waiting.value = false;
    if (before.columns === now.columns) return;

    const grown = before.size / now.size;
    if (pinched) {
      const x = point?.x ?? pinched.x;
      const y = point ? header + point.y - offset : pinched.y;
      originX.value = x;
      originY.value = y;
      shiftX.value = pinched.x - x;
      shiftY.value = pinched.y - y;
      shiftX.value = withSpring(0, SPRING.release);
      shiftY.value = withSpring(0, SPRING.release);
      settle.value = grown * pinched.scale;
    } else {
      originX.value = latest.current.width / 2;
      originY.value = height / 2;
      shiftX.value = 0;
      shiftY.value = 0;
      settle.value = clamp(grown, 1 - SETTLE_FROM, 1 + SETTLE_FROM);
    }
    settle.value = withSpring(1, SPRING.release);
  }

  const previous = useRef<Layout | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = layout;
    across.value = layout.columns;
    if (!before?.view || !layout.view) return;
    if (before.view !== layout.view || before.columns !== layout.columns) reflow(before, layout);
  }, [layout]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scroll.current.offset = event.nativeEvent.contentOffset.y;
  }, []);
  const onHeaderLayout = useCallback((event: LayoutChangeEvent) => {
    scroll.current.header = event.nativeEvent.layout.height;
  }, []);

  return {
    list,
    rows: grid.rows,
    sticky: grid.sticky,
    rowOfTile: grid.rowOfTile,
    size,
    tops,
    metrics,
    scroll,
    hero,
    locate,
    pinch,
    pinching,
    pinchStyle,
    /** Fingers leaving a pinch must not count as a tap on whatever is under them. */
    justPinched: () => Date.now() - pinchedAt.current < AFTER_PINCH_MS,
    containerProps: {
      ref: container,
      collapsable: false,
      onLayout: (event: { nativeEvent: { layout: { height: number } } }) => {
        scroll.current.height = event.nativeEvent.layout.height;
        void windowRect(container.current).then((rect) => (box.current = rect));
      },
    },
    onScroll,
    onHeaderLayout,
  };
}
