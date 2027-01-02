/**
 * The geometry of a photo grid and what moves in it: where each tile is (for the viewer to fly out of and back
 * into), and a pinch that changes how many go across.
 */
import type { FlashListRef } from "@shopify/flash-list";
import { triggerHaptic } from "../state/haptics";
import { useNavigation } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ViewInstance } from "react-native";
import { GestureStateManager, usePinchGesture } from "react-native-gesture-handler";
import { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import type { GridSection } from "@grabberx/shared/gallery/sections";
import { clamp } from "@grabberx/shared/lib/motion-core";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import {
  atRest,
  gridOffsetOf,
  heldOffset,
  levelAt,
  listOffsetOf,
  maxOffset,
  metricsOf,
  MONTH_HEIGHT,
  morphScene,
  pinnedOffset,
  reflowScene,
  rowAt,
  shapeOf,
  snapLevel,
  spotOf,
  tileSize,
} from "../core/grid-geometry";
import type { GridFrame, GridShape, ListRow, MorphMonth, MorphTile, ReflowMonth, ReflowTile } from "../core/grid-geometry";
import { COLUMN_CHOICES, gridRows } from "../core/library";
import type { AccountView, Columns, GridRow, PinchMode } from "../core/library";
import { fadeStep } from "../core/pinch-fade";
import { rowTops } from "../core/selection";
import type { StackNavigation } from "../ui/apple-stack";
import { hasLandings, interruptLandings, windowRect } from "../ui/flight";
import { useLook } from "../ui/look";
import { FAST, SPRING } from "../ui/motion";
import { markDrawn, whenDrawn } from "./thumb";
import { useFadeThrough } from "./use-fade-through";
import type { ViewerHero } from "./viewer";

const AFTER_PINCH_MS = 400;
// How far the list itself stretches in the moment before the pictures that will move are drawn over it.
const STRETCH = 0.18;
// The longest the new list gets to paint itself and its pictures before what covers them fades anyway.
const REDRAW_PATIENCE_MS = 800;
// How long a fade pinch's new list gets to paint itself before it fades in anyway: shorter, since this is the light way.
const FADE_PATIENCE_MS = 500;
// Waited for along with the pictures, which can be ready before the list shows them. No file id lacks a slash.
const LIST_PAINTED = "list";
const LEVELS = COLUMN_CHOICES.map((_, level) => level);

const laid = new WeakMap<readonly GridSection[], Map<string, GridShape>>();

/** `shapeOf`, kept: every change of the column count asks for the same grids of the same files again. */
function keptShapeOf(sections: readonly GridSection[], columns: number, width: number): GridShape {
  const known = laid.get(sections) ?? new Map<string, GridShape>();
  laid.set(sections, known);
  const key = `${columns}:${width}`;
  const shape = known.get(key) ?? shapeOf(sections, columns, width);
  known.set(key, shape);
  return shape;
}

/** The month title a list holds at its top, `top` into the grid, which whatever is drawn over it must hold too. */
function heldMonth(shape: GridShape, top: number): MorphMonth["row"] | null {
  for (let at = top > 0 ? rowAt(shape, top) : -1; at >= 0; at--) {
    const row = shape.rows[at]!;
    if (row.type === "month") return row;
  }
  return null;
}

/**
 * The list must not keep its own place when its rows change: it moves to where it guesses the old first row went and
 * then ignores scroll events for a moment, including ours, and draws rows that are nowhere on screen.
 */
export const KEEPS_NO_PLACE = { disabled: true } as const;

interface Layout extends GridShape {
  view: AccountView | null;
}

/** A change of the column count in progress, or settling: what is drawn over the list. */
export interface Morph {
  id: number;
  view: AccountView;
  /** A choice from the menu, straight from one column count to the other, rather than a pinch through them all. */
  direct: boolean;
  /** The column choice each of `shapes`, `offsets` and `sizes` is for. */
  choices: number[];
  /** Which of them it began at. */
  start: number;
  /** The grid, where it is scrolled to, and how big a tile is. */
  shapes: GridShape[];
  offsets: number[];
  sizes: number[];
  frame: GridFrame;
  tiles: MorphTile[];
  months: MorphMonth[];
  /** The month title held at the top of the list, where the look has one. */
  pinned: MorphMonth["row"] | null;
}

/** The files whose tiles are on screen once the morph has reached `columns`. */
function inSightOf(morph: Morph, columns: number): string[] {
  const at = morph.choices.indexOf(COLUMN_CHOICES.indexOf(columns as Columns));
  return morph.tiles
    .filter(({ y }) => y[at]! < morph.frame.height && y[at]! + morph.sizes[at]! > 0)
    .map(({ tile }) => fileIdOf(tile.account, tile.post.items[0]!.path));
}

/** Tiles moving to where a filter, sort or delete put them: what is drawn over the list until they land. */
export interface Reflow {
  id: number;
  view: AccountView | null;
  size: number;
  /** Where the list is scrolled to now. */
  offset: number;
  /** The height of the list's own header, which the reflow leaves uncovered. */
  header: number;
  tiles: ReflowTile[];
  months: ReflowMonth[];
  pinned: MorphMonth["row"] | null;
}

/** Where a list that is only now being made starts: a distance, and the row and the way into it that come to that. */
interface Opening {
  offset: number;
  row: number;
  into: number;
  /** The list's own header (the album's title) is still on screen there. */
  atTop: boolean;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export function useGrid({
  view,
  columns,
  width,
  topInset,
  bottomInset,
  onColumns,
  mode = "live",
}: {
  view: AccountView | null;
  columns: number;
  width: number;
  /** How much of the top and bottom of the list something floats over. */
  topInset: number;
  bottomInset: number;
  /** Without it a pinch does nothing. */
  onColumns?: (columns: Columns) => void;
  /** Whether a pinch moves every tile with the fingers, or fades to the next column count past a point. */
  mode?: PinchMode;
}) {
  const { glass, still } = useLook();
  const size = tileSize(width, columns);
  const grid = useMemo(() => gridRows(view?.sections ?? [], columns), [view, columns]);
  const metrics = useMemo(() => metricsOf(columns, size), [columns, size]);
  const tops = useMemo(() => rowTops(grid.rows, metrics), [grid, metrics]);
  const layout = useMemo<Layout>(
    () => ({ view, columns, size, rows: grid.rows, rowOfTile: grid.rowOfTile, tops }),
    [view, columns, size, grid, tops],
  );

  const list = useRef<FlashListRef<GridRow>>(null);
  const container = useRef<ViewInstance>(null);
  const box = useRef<Rect | null>(null);
  const measure = async (): Promise<boolean> => {
    const rect = await windowRect(container.current);
    if (rect) box.current = atRest(rect);
    return rect !== null;
  };
  // `offset` is in the grid's own measure (`tops`), which the list's own scroll distance can differ from: see `ListRow`.
  const scroll = useRef({ offset: 0, header: 0, height: 0 });
  // Classic keeps the month title at the top of the list, over the tiles. In Liquid Glass it scrolls with them.
  const pinned = glass ? 0 : MONTH_HEIGHT;
  const latest = useRef({ layout, width, topInset, bottomInset, pinned, onColumns });
  latest.current = { layout, width, topInset, bottomInset, pinned, onColumns };
  const frameNow = (): GridFrame => ({
    header: scroll.current.header,
    height: scroll.current.height,
    bottom: latest.current.bottomInset,
  });
  /** Where the list has the first edge of a row, in its own scroll distance. */
  const listTopOf = (row: number): number | null => {
    const shown = list.current;
    const at = shown?.getLayout(row);
    return shown && at ? at.y + shown.getFirstItemOffset() : null;
  };
  /** Sends the list to `offset`, in the grid's measure, by way of the row there as the list has it. */
  const scrollTo = (offset: number) => {
    scroll.current.offset = offset;
    list.current?.scrollToOffset({
      offset: listOffsetOf(latest.current.layout, scroll.current.header, offset, listTopOf),
      animated: false,
    });
  };

  const hero = useMemo<ViewerHero>(() => {
    function tileOf(fileId: string) {
      const now = latest.current.layout;
      const index = now.view?.files.find((file) => file.id === fileId)?.tile;
      const spot = index === undefined ? null : spotOf(now, index);
      return spot ? { ...spot, size: now.size } : null;
    }
    const onScreen = (top: number) => scroll.current.header + top - scroll.current.offset;
    /** Whether a tile at `y` is clear of everything that floats over the list. */
    const clear = (y: number, height: number) =>
      y >= latest.current.topInset + latest.current.pinned && y + height <= scroll.current.height - latest.current.bottomInset;

    const findSync: ViewerHero["findSync"] = (fileId, whole) => {
      const found = tileOf(fileId);
      if (!found) return null;
      const origin = box.current;
      if (!origin) return undefined;
      const y = onScreen(found.top);
      if (y + found.size < 0 || y > scroll.current.height || (whole && !clear(y, found.size))) return null;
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
        if (reveal && !clear(onScreen(found.top), found.size)) {
          const middle = scroll.current.header + found.top - (scroll.current.height - found.size) / 2;
          const offset = clamp(middle, 0, maxOffset(latest.current.layout, frameNow()));
          // Noted first, so the scroll this causes isn't taken for the user's.
          scrollTo(offset);
          await nextFrame();
          await nextFrame();
          // The list only guessed where rows it hadn't drawn were, and now it has drawn them: sent again by where it
          // really has them, so the picture flies to the tile and not to the guess.
          scrollTo(offset);
          await nextFrame();
          await nextFrame();
        }
        if (!(await measure())) return null;
        return findSync(fileId) ?? null;
      },
    };
  }, []);

  // Measured again once the screen has stopped moving: the first time may have been on the way in.
  const navigation = useNavigation<StackNavigation>();
  useEffect(() => {
    const stops = [navigation.addListener("transitionEnd", () => void measure()), navigation.addListener("focus", () => void measure())];
    return () => stops.forEach((stop) => stop());
  }, [navigation]);

  // A level is a position along `COLUMN_CHOICES`, and a pinch moves between them without stopping.
  const level = useSharedValue(Math.max(0, COLUMN_CHOICES.indexOf(columns as Columns)));
  /** Where the grid is, or is settling to. */
  const across = useSharedValue(level.value);
  const began = useSharedValue(level.value);
  const pinchOn = useSharedValue(false);
  const widened = useSharedValue(false);
  /** How strongly the morph covers the list: it comes at once and fades away. */
  const veil = useSharedValue(0);
  const stretch = useSharedValue(1);
  const originX = useSharedValue(0);
  const originY = useSharedValue(0);
  /** How far a choice from the menu has got, 0 to 1. */
  const glide = useSharedValue(0);
  const sizes = useMemo(() => COLUMN_CHOICES.map((choice) => tileSize(width, choice)), [width]);
  const fade = useFadeThrough();
  const fading = useSharedValue(mode === "fade");
  fading.value = mode === "fade";
  /** The pinch's scale when the fade pinch last took a step. */
  const stepScale = useSharedValue(1);

  const [reflow, setReflow] = useState<Reflow | null>(null);
  const reflows = useRef(0);
  const endReflow = useCallback((id?: number) => setReflow((current) => (current && (id === undefined || current.id === id) ? null : current)), []);
  const [pinching, setPinching] = useState(false);
  const pinchedAt = useRef(0);
  const [morph, setMorph] = useState<Morph | null>(null);
  const morphing = useRef<Morph | null>(null);
  const morphs = useRef(0);
  // The column count asked for and not yet on screen, where the list goes when it is, and the morph waiting for that.
  const pending = useRef<{ columns: number; offset: number; morph: number } | null>(null);
  // Set from the moment a pinch is let go until the list has taken over, for a touch that can't wait for that.
  const finish = useRef<(() => void) | null>(null);
  /** The column choice that was let go of or picked. */
  const going = useRef(0);
  /** The morph whose new list is in, painting under it or already shown: it has nothing left to settle. */
  const handed = useRef(0);
  /** The morph whose list is ready under it, and the one whose cover is no longer wanted: landed, or touched. */
  const ready = useRef(0);
  const done = useRef(0);
  const redraw = useRef<(() => void) | null>(null);
  const again = useRef(0);
  const fadingIn = useRef(0);
  // A grid that is gone must not be sent anywhere, and what it waits for would keep all of it in memory.
  useEffect(
    () => () => {
      redraw.current?.();
      redraw.current = null;
      cancelAnimationFrame(again.current);
      cancelAnimationFrame(fadingIn.current);
    },
    [],
  );

  function show(next: Morph | null) {
    morphing.current = next;
    setMorph(next);
  }
  function clearMorph(id: number) {
    if (morphing.current?.id === id) show(null);
  }
  /** Takes the morph away to show the list again. */
  function uncover(atOnce = false) {
    const current = morphing.current;
    finish.current = null;
    redraw.current?.();
    redraw.current = null;
    if (!current) return;
    if (atOnce) {
      veil.value = 0;
      show(null);
      return;
    }
    veil.value = withTiming(0, FAST, () => {
      "worklet";
      scheduleOnRN(clearMorph, current.id);
    });
  }

  /** The cover goes once it isn't wanted and the list under it can be seen. Both together, the two look the same. */
  function lift() {
    const id = morphing.current?.id;
    if (id !== undefined && ready.current === id && done.current === id) uncover(true);
  }
  /** The tiles have arrived where they were going. */
  function landed() {
    done.current = morphing.current?.id ?? 0;
    lift();
  }

  /** Draws over the list what moves between `choices`, from the one on screen, around (x, y). */
  function cover(x: number, y: number, chosen: number, choices: number[], direct: boolean): boolean {
    endReflow();
    // A change that starts before the last one has settled settles it first.
    finish.current?.();
    const now = latest.current.layout;
    const shown = now.view;
    if (!shown || shown.files.length === 0) return false;
    const start = choices.indexOf(chosen);
    const shapes = choices.map((choice) => {
      const count = COLUMN_CHOICES[choice]!;
      return count === now.columns ? now : keptShapeOf(shown.sections, count, latest.current.width);
    });
    const frame = frameNow();
    // The list may still be on its way to where the last change left it.
    const waiting = pending.current;
    const offset = waiting && waiting.columns === COLUMN_CHOICES[chosen] ? waiting.offset : scroll.current.offset;
    const offsets = shapes.map((shape, at) => (at === start ? offset : pinnedOffset(shapes[start]!, shape, offset, { x, y }, frame)));
    const near = choices.map((_, at) => at).filter((at) => Math.abs(at - start) <= 1);
    const scene = morphScene(shapes, offsets, frame, near);
    show({
      id: ++morphs.current,
      view: shown,
      direct,
      choices,
      start,
      shapes,
      offsets,
      sizes: shapes.map((shape) => shape.size),
      frame,
      ...scene,
      pinned: latest.current.pinned > 0 ? heldMonth(shapes[start]!, offset - frame.header) : null,
    });
    return true;
  }

  /** Heads for `target`, with a way for a touch that can't wait to get there at once. */
  function headFor(target: number) {
    going.current = target;
    finish.current = () => {
      settle(target);
      uncover(true);
    };
  }

  function beginPinch(x: number, y: number, chosen: number) {
    // A 3-finger system gesture (e.g. screenshot swipe) can cancel the pinch before this RN callback runs.
    if (!pinchOn.value) {
      setPinching(false);
      uncover(true);
      return;
    }
    pinchedAt.current = Date.now();
    setPinching(true);
    cover(x, y, chosen, LEVELS, false);
  }

  /** The pinch has gone more than one choice from where it began, so more pictures are about to come into sight. */
  function widen() {
    const current = morphing.current;
    if (current && !current.direct) show({ ...current, ...morphScene(current.shapes, current.offsets, current.frame, LEVELS) });
  }

  function releasePinch(target: number) {
    pinchedAt.current = Date.now();
    setPinching(false);
    if (COLUMN_CHOICES[target] !== latest.current.layout.columns) triggerHaptic();
    headFor(target);
    // Asked for now, while the tiles are still on their way, so it is there to scroll as soon as they are let go.
    settle(target);
  }

  /** A fade pinch has started or ended: the list holds still under the fingers meanwhile. */
  function holdForPinch(on: boolean) {
    pinchedAt.current = Date.now();
    setPinching(on);
  }

  /**
   * A fade pinch went far enough: the grid fades out, comes back at `target` with the spot under the fingers (x, y)
   * where it was, and fades in once the new list has painted.
   */
  function fadeTo(target: number, x: number, y: number) {
    endReflow();
    finish.current?.();
    const next = COLUMN_CHOICES[target]!;
    const now = latest.current.layout;
    const shown = now.view;
    if (!shown || shown.files.length === 0 || next === now.columns) {
      latest.current.onColumns?.(next);
      fade.reset();
      return;
    }
    triggerHaptic();
    const offset = pinnedOffset(now, keptShapeOf(shown.sections, next, latest.current.width), scroll.current.offset, { x, y }, frameNow());
    fade.out(() => {
      fadeWaiting.current = true;
      pending.current = { columns: next, offset, morph: 0 };
      latest.current.onColumns?.(next);
    });
  }
  /** Set from a fade pinch's fade out until its new list is in: that list fades in once it has painted. */
  const fadeWaiting = useRef(false);

  /** The list is laid out the way the tiles are going, under the cover. */
  function settle(target: number) {
    const next = COLUMN_CHOICES[target]!;
    const current = morphing.current;
    if (!current) {
      latest.current.onColumns?.(next);
      return;
    }
    const at = current.choices.indexOf(target);
    // Once the new list is in, it may have been scrolled since, and must not be sent back.
    if (at < 0 || (current.id === handed.current && next === latest.current.layout.columns)) return;
    const offset = current.offsets[at]!;
    if (next === latest.current.layout.columns) {
      // Takes back a change that was asked for and never drawn.
      if (pending.current) latest.current.onColumns?.(next);
      pending.current = null;
      if (Math.abs(offset - scroll.current.offset) > 1) place(latest.current.layout, offset);
      ready.current = current.id;
      lift();
    } else if (pending.current?.columns !== next) {
      pending.current = { columns: next, offset, morph: current.id };
      latest.current.onColumns?.(next);
    }
  }

  /**
   * A column count picked from the menu: every tile goes from where it is to where it will be on the release spring
   * (useFlip on the PC), around the middle of the screen. It starts once the tiles that move are on screen (`begin`).
   */
  function choose(next: Columns) {
    pinchedAt.current = Date.now();
    finish.current?.();
    const start = COLUMN_CHOICES.indexOf((pending.current?.columns ?? latest.current.layout.columns) as Columns);
    const target = COLUMN_CHOICES.indexOf(next);
    if (start === target) return;
    triggerHaptic();
    cancelAnimation(glide);
    glide.value = 0;
    across.value = target;
    if (!cover(latest.current.width / 2, scroll.current.height / 2, start, [start, target], true)) {
      latest.current.onColumns?.(next);
      return;
    }
    headFor(target);
  }

  /** The morph with this id has been drawn. */
  function begin(id: number) {
    const current = morphing.current;
    if (current?.id !== id || !current.direct || !finish.current) return;
    const target = current.choices[1]!;
    glide.value = still
      ? withTiming(1, { duration: 0 }, () => {
          "worklet";
          scheduleOnRN(landed);
        })
      : withSpring(1, SPRING.pinch, (finished) => {
          "worklet";
          if (finished) scheduleOnRN(landed);
        });
    settle(target);
  }

  /**
   * Android scrolls before it lays out what arrived with the order. Near the end of a list that just got taller the
   * scroll stops at the old end without an event to say so, and the list goes on drawing rows for a place the screen
   * never reached: blank until a touch. So a scroll that comes with new rows is sent again once they are laid out.
   */
  function onceLaidOut(send: () => void) {
    cancelAnimationFrame(again.current);
    again.current = requestAnimationFrame(() => {
      again.current = requestAnimationFrame(send);
    });
  }

  /**
   * Scrolls to a distance by way of the row there. The list learns its rows' heights only by drawing them, so right
   * after they change it can only be sent to a row, and it corrects itself on the way.
   */
  function place(shape: GridShape, offset: number) {
    scroll.current.offset = offset;
    if (shape.rows.length === 0) return;
    const y = offset - scroll.current.header;
    const row = rowAt(shape, y);
    const send = () => void list.current?.scrollToIndex({ index: row, viewOffset: y - shape.tops[row]!, animated: false });
    send();
    onceLaidOut(send);
  }

  /** The new list was told where to start. This is the second telling. */
  function arrive({ offset, row, into }: Opening) {
    scroll.current.offset = offset;
    onceLaidOut(() => {
      const top = listTopOf(row);
      if (top !== null) list.current?.scrollToOffset({ offset: top + into, animated: false });
    });
  }

  const previous = useRef<Layout | null>(null);
  // Each column count gets a list of its own, made already scrolled to where it belongs. One carried over keeps the old
  // row heights, and the tiles it shuffles about on the way can be left showing the pictures they had before.
  const opening = useMemo<Opening | null>(() => {
    const before = previous.current;
    if (!before?.view || !layout.view || layout.rows.length === 0) return null;
    const asked = pending.current;
    const offset = asked?.columns === layout.columns ? asked.offset : heldOffset(before, layout, scroll.current.offset, frameNow());
    const y = offset - scroll.current.header;
    const row = rowAt(layout, y);
    return { offset, row, into: y - layout.tops[row]!, atTop: y <= 0 };
  }, [layout.columns]);

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = layout;
    if (before?.columns !== layout.columns && !pinchOn.value) across.value = Math.max(0, COLUMN_CHOICES.indexOf(layout.columns as Columns));
    if (!before?.view || !layout.view) {
      // A fade pinch whose grid went away (the listing refreshed, the account is gone) before its new list came in:
      // nothing will paint to fade in, so the grid shows again at once and takes pinches again.
      if (fadeWaiting.current) {
        fadeWaiting.current = false;
        pending.current = null;
        redraw.current?.();
        redraw.current = null;
        fade.reset();
      }
      return;
    }
    if (before.view === layout.view && before.columns === layout.columns) return;

    if (before.columns === layout.columns) {
      const was = scroll.current.offset;
      const frame = frameNow();
      const offset = heldOffset(before, layout, was, frame);
      if (Math.abs(offset - was) > 0.5) place(layout, offset);
      // The tiles on screen go from where they were to where the change put them (useFlip on the PC).
      if (!still && !morphing.current && frame.height > 0) {
        const scene = reflowScene(before, layout, was, offset, frame);
        if (scene.tiles.length > 0) {
          const pinned = latest.current.pinned > 0 ? heldMonth(layout, offset - frame.header) : null;
          setReflow({ id: ++reflows.current, view: layout.view, size: layout.size, offset, header: frame.header, ...scene, pinned });
        }
      }
      return;
    }
    if (opening) arrive(opening);
    if (fadeWaiting.current) {
      fadeWaiting.current = false;
      pending.current = null;
      redraw.current?.();
      // After `arrive` has sent the list where it belongs, a frame later.
      redraw.current = whenDrawn([LIST_PAINTED], FADE_PATIENCE_MS, () => {
        redraw.current = null;
        fadingIn.current = requestAnimationFrame(() => {
          fadingIn.current = requestAnimationFrame(() => {
            fadingIn.current = requestAnimationFrame(fade.fadeIn);
          });
        });
      });
      return;
    }
    const waited = pending.current;
    if (waited?.columns !== layout.columns) {
      // Whatever was drawn over the list is for a grid that is gone.
      uncover(true);
      return;
    }
    pending.current = null;
    handed.current = waited.morph;
    // Unless a newer pinch has drawn its own over the list.
    const over = morphing.current;
    if (over?.id !== waited.morph) return;
    redraw.current = whenDrawn([LIST_PAINTED, ...inSightOf(over, layout.columns)], REDRAW_PATIENCE_MS, () => {
      ready.current = waited.morph;
      lift();
    });
  }, [layout]);

  const claim = (event: { numberOfTouches: number; handlerTag: number }) => {
    "worklet";
    if (event.numberOfTouches === 2) GestureStateManager.activate(event.handlerTag);
    else if (pinchOn.value && event.numberOfTouches > 2) GestureStateManager.deactivate(event.handlerTag);
  };
  const pinch = usePinchGesture({
    enabled: Boolean(onColumns),
    // A second finger takes the touch at once. Waiting for the two to spread lets the list start scrolling first,
    // above all when they move up and down.
    onTouchesDown: claim,
    onTouchesMove: claim,
    onTouchesUp: (event) => {
      if (pinchOn.value && event.numberOfTouches !== 2) GestureStateManager.deactivate(event.handlerTag);
    },
    onTouchesCancel: (event) => {
      if (pinchOn.value) GestureStateManager.deactivate(event.handlerTag);
    },
    onActivate: (event) => {
      pinchOn.value = true;
      if (fading.value) {
        stepScale.value = 1;
        originX.value = event.focalX;
        originY.value = event.focalY;
        scheduleOnRN(holdForPinch, true);
        return;
      }
      widened.value = false;
      cancelAnimation(level);
      began.value = across.value;
      level.value = across.value;
      stretch.value = 1;
      originX.value = event.focalX;
      originY.value = event.focalY;
      scheduleOnRN(beginPinch, event.focalX, event.focalY, across.value);
    },
    onUpdate: (event) => {
      if (!pinchOn.value || event.numberOfPointers < 2) return;
      if (fading.value) {
        if (fade.busy.value) return;
        const step = fadeStep(event.scale, stepScale.value);
        if (step === 0) return;
        stepScale.value = event.scale;
        const target = clamp(across.value + step, 0, sizes.length - 1);
        if (target === across.value) return;
        across.value = target;
        originX.value = event.focalX;
        originY.value = event.focalY;
        scheduleOnRN(fadeTo, target, event.focalX, event.focalY);
        return;
      }
      level.value = levelAt(sizes, sizes[began.value]! * event.scale);
      stretch.value = clamp(event.scale, 1 - STRETCH, 1 + STRETCH);
      if (!widened.value && Math.abs(level.value - began.value) > 1) {
        widened.value = true;
        scheduleOnRN(widen);
      }
    },
    onDeactivate: () => {
      if (!pinchOn.value) return;
      pinchOn.value = false;
      if (fading.value) {
        scheduleOnRN(holdForPinch, false);
        return;
      }
      const target = snapLevel(began.value, level.value, sizes.length);
      across.value = target;
      scheduleOnRN(releasePinch, target);
      stretch.value = withSpring(1, SPRING.pinch);
      level.value = withSpring(target, SPRING.pinch, (finished) => {
        if (finished) scheduleOnRN(landed);
      });
    },
  });
  const pinchStyle = useAnimatedStyle(() => ({
    transformOrigin: [originX.value, originY.value, 0],
    opacity: fade.opacity.value,
    transform: [{ scale: veil.value > 0 ? 1 : stretch.value * fade.scale.value }],
  }));

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = gridOffsetOf(latest.current.layout, scroll.current.header, event.nativeEvent.contentOffset.y, firstListRow());
    // A picture flying into the grid was aimed at where its tile was.
    if (hasLandings() && Math.abs(offset - scroll.current.offset) > 0.5) interruptLandings();
    scroll.current.offset = offset;
    /** Whether the scroll is the grid's own, on its way to a new column count, rather than a finger's. */
    return morphing.current !== null;
  }, []);
  /** The first row the list shows, as the list has it, to tell its distances from the grid's. */
  function firstListRow(): ListRow | null {
    let row = -1;
    try {
      row = list.current?.getFirstVisibleIndex() ?? -1;
    } catch {
      // Not laid out yet: it has no rows to go by.
      return null;
    }
    const top = row < 0 ? null : listTopOf(row);
    return top === null ? null : { row, top };
  }
  const onHeaderLayout = useCallback((event: LayoutChangeEvent) => {
    scroll.current.header = event.nativeEvent.layout.height;
  }, []);

  return {
    list,
    /** The `key` of the list, and with `startAt` how a fresh one begins where the last one was. */
    listKey: layout.columns,
    onListLoad: () => {
      markDrawn(LIST_PAINTED);
      // A finger already waiting takes the list as it is: its pictures are decoded and follow at once.
      const id = morphing.current?.id;
      if (id !== undefined && handed.current === id && done.current === id) uncover(true);
    },
    // With the title still on screen the new list starts at its top and `arrive` takes it the rest of the way. A start
    // index there makes FlashList take the first row's top for where it is, so it pins that row's month over the title.
    startAt:
      opening && !opening.atTop
        ? { initialScrollIndex: opening.row, initialScrollIndexParams: { viewOffset: opening.into } }
        : { initialScrollIndex: undefined, initialScrollIndexParams: undefined },
    choose,
    rows: grid.rows,
    /** Scrolls to a distance in the grid's measure, as `scroll` has it, and not the list's own. */
    scrollTo,
    /** The furthest the list scrolls, with `bottom` the room the list keeps under its last row. */
    maxScroll: (bottom: number) => maxOffset(latest.current.layout, { ...frameNow(), bottom }),
    sticky: grid.sticky,
    rowOfTile: grid.rowOfTile,
    size,
    tops,
    metrics,
    scroll,
    hero,
    pinch,
    pinching,
    pinchStyle,
    /** To draw over the list with `GridMorph`, while there is one. */
    morph: morph ? { ...morph, level: morph.direct ? glide : level, veil, stretch, originX, originY, begin } : null,
    /** Fingers leaving a pinch must not count as a tap on whatever is under them. */
    justPinched: () => Date.now() - pinchedAt.current < AFTER_PINCH_MS,
    containerProps: {
      ref: container,
      collapsable: false,
      onLayout: (event: { nativeEvent: { layout: { height: number } } }) => {
        scroll.current.height = event.nativeEvent.layout.height;
        void measure();
      },
      onTouchStart: () => {
        // A finger doesn't wait for the tiles to land. The cover goes at once if the list under it can be seen, and as
        // soon as it can otherwise: never to a blank screen, and never left lying over a list that scrolls.
        const current = morphing.current;
        if (finish.current && current) {
          if (current.id !== handed.current) settle(going.current);
          done.current = current.id;
          lift();
        }
        interruptLandings();
        endReflow();
      },
    },
    onScroll,
    onHeaderLayout,
    /** To draw over the list with `GridReflow` while tiles move to a new order. */
    reflow,
    endReflow,
  };
}
