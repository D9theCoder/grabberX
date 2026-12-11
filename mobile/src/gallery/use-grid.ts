/**
 * The geometry of a photo grid and what moves in it: where each tile is (for the viewer to fly out of and back
 * into), a pinch that changes how many go across, and tiles travelling to their new places when the grid changes.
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
import { rowTops } from "../core/selection";
import { useMedia } from "../state/library-context";
import { fly, setMoving, windowRect } from "../ui/flight";
import { useLook } from "../ui/look";
import { SPRING } from "../ui/motion";
import { thumbOf } from "./thumb";
import { GAP, MONTH_HEIGHT, tileSize } from "./tile";
import type { ViewerHero } from "./viewer";

const PINCH_STEP = 1.3;
const PINCH_COMMIT = 1.12;
const AFTER_PINCH_MS = 400;
const MOVED_AT_MOST = 60;

interface Layout {
  view: AccountView | null;
  columns: number;
  size: number;
  rows: GridRow[];
  rowOfTile: number[];
  tops: number[];
}

/** Where every tile is inside the grid, by the file it shows. */
function placesOf({ rows, tops, size }: Layout): Map<string, Rect> {
  const places = new Map<string, Rect>();
  rows.forEach((row, at) => {
    if (row.type !== "tiles") return;
    row.tiles.forEach(({ tile }, column) => {
      places.set(fileIdOf(tile.account, tile.post.items[0]!.path), { left: column * (size + GAP), top: tops[at]!, width: size, height: size });
    });
  });
  return places;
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
  const { session, sync, away } = useMedia();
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
  const latest = useRef({ layout, topInset, bottomInset, pinned, onColumns });
  latest.current = { layout, topInset, bottomInset, pinned, onColumns };

  const hero = useMemo<ViewerHero>(
    () => ({
      find: async (fileId, reveal) => {
        const { layout: now, topInset: top, bottomInset: bottom, pinned: title } = latest.current;
        const index = now.view?.files.find((file) => file.id === fileId)?.tile;
        const at = index === undefined ? undefined : now.rowOfTile[index];
        const row = at === undefined ? undefined : now.rows[at];
        if (at === undefined || row?.type !== "tiles") return null;
        const column = row.tiles.findIndex((entry) => entry.index === index);
        const tile = row.tiles[column]!.tile;
        const onScreen = () => scroll.current.header + now.tops[at]! - scroll.current.offset;
        let y = onScreen();
        const covered = y < top + title || y + now.size > scroll.current.height - bottom;
        if (covered && reveal) {
          const offset = Math.max(0, scroll.current.header + now.tops[at]! - (scroll.current.height - now.size) / 2);
          list.current?.scrollToOffset({ offset, animated: false });
          await nextFrame();
          await nextFrame();
          y = onScreen();
        } else if (y + now.size < 0 || y > scroll.current.height) {
          return null;
        }
        const origin = await windowRect(container.current);
        if (!origin) return null;
        return {
          rect: { left: origin.left + column * (now.size + GAP), top: origin.top + y, width: now.size, height: now.size },
          key: fileIdOf(tile.account, tile.post.items[0]!.path),
        };
      },
    }),
    [],
  );

  const scale = useSharedValue(1);
  const originX = useSharedValue(0);
  const originY = useSharedValue(0);
  const base = useSharedValue(1);
  const across = useSharedValue(columns);
  const [pinching, setPinching] = useState(false);
  const pinchedAt = useRef(0);
  // Where a pinch left the grid, so the tiles can set off from there.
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
      originX.value = event.focalX;
      originY.value = event.focalY;
      scheduleOnRN(holdScroll, true);
    },
    onUpdate: (event) => {
      const ratio = event.scale / base.value;
      const next = after(across.value, ratio);
      if (next !== null && (ratio >= PINCH_STEP || ratio <= 1 / PINCH_STEP)) {
        base.value = event.scale;
        across.value = next;
        scheduleOnRN(commit, next, scale.value, originX.value, originY.value);
        return;
      }
      scale.value = next !== null ? clamp(ratio, 0.75, 1.4) : 1 + Math.sign(ratio - 1) * rubberBand(Math.abs(ratio - 1), 0.3);
    },
    onDeactivate: () => {
      const next = after(across.value, scale.value);
      if (next !== null && (scale.value >= PINCH_COMMIT || scale.value <= 1 / PINCH_COMMIT)) {
        across.value = next;
        scheduleOnRN(commit, next, scale.value, originX.value, originY.value);
      } else {
        scale.value = withSpring(1, SPRING.release);
      }
      scheduleOnRN(holdScroll, false);
    },
  });
  const pinchStyle = useAnimatedStyle(() => ({
    transformOrigin: [originX.value, originY.value, 0],
    transform: [{ scale: scale.value }],
  }));

  /** Where a file's tile is on screen now, without moving anything. Null when it isn't in sight. */
  function locate(fileId: string): Rect | null {
    const now = latest.current.layout;
    const index = now.view?.files.find((file) => file.id === fileId)?.tile;
    const at = index === undefined ? undefined : now.rowOfTile[index];
    const row = at === undefined ? undefined : now.rows[at];
    const origin = box.current;
    if (at === undefined || row?.type !== "tiles" || !origin) return null;
    const y = scroll.current.header + now.tops[at]! - scroll.current.offset;
    if (y + now.size < 0 || y > scroll.current.height) return null;
    const column = row.tiles.findIndex((entry) => entry.index === index);
    return { left: origin.left + column * (now.size + GAP), top: origin.top + y, width: now.size, height: now.size };
  }

  async function reflow(before: Layout, now: Layout) {
    const { header, height } = scroll.current;
    const was = scroll.current.offset;
    const from = placesOf(before);
    const to = placesOf(now);
    const pinched = released.current;
    released.current = null;

    let offset = was;
    if (pinched) {
      // The tile under the fingers stays under them.
      const y = was + pinched.y - header;
      const x = pinched.x;
      for (const [id, rect] of from) {
        if (x >= rect.left && x <= rect.left + rect.width + GAP && y >= rect.top && y <= rect.top + rect.height + GAP) {
          const target = to.get(id);
          if (target) offset = header + target.top + target.height / 2 - pinched.y;
          break;
        }
      }
    }
    const last = now.tops.at(-1) ?? 0;
    offset = clamp(offset, 0, Math.max(0, header + last + now.size + latest.current.bottomInset - height));
    if (offset !== was) {
      scroll.current.offset = offset;
      list.current?.scrollToOffset({ offset, animated: false });
    }
    scale.value = 1;

    const origin = box.current;
    if (!origin || !session || !now.view) return;
    const place = (rect: Rect, scrolled: number) => ({ ...rect, left: origin.left + rect.left, top: origin.top + header + rect.top - scrolled });
    const visible = (rect: Rect) => rect.top + rect.height > origin.top && rect.top < origin.top + height;
    const moves: { id: string; from: Rect; to: Rect }[] = [];
    for (const [id, target] of to) {
      const source = from.get(id);
      if (!source) continue;
      let start = place(source, was);
      const end = place(target, offset);
      if (pinched) {
        const x = origin.left + pinched.x;
        const y = origin.top + pinched.y;
        start = {
          left: x + (start.left - x) * pinched.scale,
          top: y + (start.top - y) * pinched.scale,
          width: start.width * pinched.scale,
          height: start.height * pinched.scale,
        };
      }
      if (!visible(start) && !visible(end)) continue;
      if (Math.abs(start.left - end.left) < 1 && Math.abs(start.top - end.top) < 1 && Math.abs(start.width - end.width) < 1) continue;
      moves.push({ id, from: start, to: end });
      if (moves.length >= MOVED_AT_MOST) break;
    }
    if (moves.length === 0) return;

    setMoving(new Set(moves.map((move) => move.id)));
    // The copies fly over everything, so they are cut off where the tab bar covers the grid. Glass lets them show.
    const clip = { ...origin, height: origin.height - (glass ? 0 : latest.current.bottomInset) };
    const flights = moves.map((move) =>
      fly({ source: thumbOf(now.view!.source.get(move.id)!, session, sync, away), from: move.from, to: move.to, clip, spring: "release" }),
    );
    await flights[0]!.landed;
    // A later change has its own tiles in the air and clears them itself.
    if (latest.current.layout === now) setMoving(null);
    for (const flight of flights) flight.end(false);
  }

  const previous = useRef<Layout | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = layout;
    across.value = layout.columns;
    if (!before?.view || !layout.view) return;
    if (before.view !== layout.view || before.columns !== layout.columns) void reflow(before, layout);
  }, [layout]);
  useLayoutEffect(() => () => setMoving(null), []);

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
