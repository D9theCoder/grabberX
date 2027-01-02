/**
 * A pinch on the Library's covers: two, four or six across (`HOME_COLUMN_CHOICES`). In the "live" mode every cover
 * in sight moves and grows with the fingers, drawn over the list (`CardMorph`), and the list for the count it is let
 * go at takes over under them. In the "fade" mode the list fades out once the fingers have gone far enough and comes
 * back with the next count (`useFadeThrough`). Either way the cover under the fingers stays under them.
 */
import type { FlashListRef } from "@shopify/flash-list";
import { triggerHaptic } from "../state/haptics";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PixelRatio } from "react-native";
import { GestureStateManager, usePinchGesture } from "react-native-gesture-handler";
import { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { clamp } from "@grabberx/shared/lib/motion-core";
import { cardLayouts, cardOpening, cardsInSight, heldCardOffset } from "../core/card-grid";
import type { CardFrame, CardLayout } from "../core/card-grid";
import { levelAt, snapLevel } from "../core/grid-geometry";
import { HOME_COLUMN_CHOICES } from "../core/library";
import type { AlbumCard, HomeColumns, PinchMode } from "../core/library";
import { fadeStep } from "../core/pinch-fade";
import { FAST, SPRING } from "../ui/motion";
import { markDrawn, whenDrawn } from "./thumb";
import { useFadeThrough } from "./use-fade-through";

const AFTER_PINCH_MS = 400;
// Marked once the covers' list has painted. No file id lacks a slash.
const CARDS_PAINTED = "cards";
// The longest the new list gets to show its covers before what is drawn over it goes anyway.
const LIVE_PATIENCE_MS = 700;
const FADE_PATIENCE_MS = 500;
// More than a tall phone holds at six across, in all three layouts at once.
const MOST_MOVING = 160;

/** The covers in motion with a live pinch, and where each of the three grids has them. */
export interface CardMorph {
  id: number;
  start: number;
  layouts: CardLayout[];
  /** Where each grid is scrolled to, keeping the cover under the fingers. */
  offsets: number[];
  /** The cards drawn moving, by their place in `cards`. */
  cards: { card: AlbumCard; index: number }[];
  header: number;
  level: SharedValue<number>;
  /** Called once it is drawn, so the list under it can go. */
  onShown: () => void;
}

export function useCardZoom({
  cards,
  columns,
  width,
  mode,
  enabled,
  frame,
  offset,
  onColumns,
}: {
  cards: readonly AlbumCard[];
  columns: HomeColumns;
  width: number;
  mode: PinchMode;
  enabled: boolean;
  /** The title's height, the room under the last row, and the list's height. */
  frame: () => CardFrame;
  /** How far the list is scrolled now. */
  offset: () => number;
  onColumns: (columns: HomeColumns) => void;
}) {
  const fontScale = PixelRatio.getFontScale();
  const layouts = useMemo(() => cardLayouts(width, fontScale), [width, fontScale]);
  const at = Math.max(0, HOME_COLUMN_CHOICES.indexOf(columns));
  const layout = layouts[at]!;
  const list = useRef<FlashListRef<AlbumCard>>(null);
  const latest = useRef({ cards, layouts, at, frame, offset, onColumns });
  latest.current = { cards, layouts, at, frame, offset, onColumns };

  const fade = useFadeThrough();
  const fading = useSharedValue(mode === "fade");
  fading.value = mode === "fade";
  const pinchOn = useSharedValue(false);
  const began = useSharedValue(at);
  const across = useSharedValue(at);
  const level = useSharedValue(at);
  const stepScale = useSharedValue(1);
  /** The list itself, apart from the fade: hidden while a live pinch draws its covers over it. */
  const listShown = useSharedValue(1);
  const covers = useMemo(() => layouts.map((each) => each.cover), [layouts]);

  const [pinching, setPinching] = useState(false);
  const pinchedAt = useRef(0);
  const [morph, setMorph] = useState<CardMorph | null>(null);
  const morphing = useRef<CardMorph | null>(null);
  const morphs = useRef(0);
  /** True once uncover has started for the current morph, so a late rAF `onShown` can never re-hide the list. */
  const uncovering = useRef(false);
  /** Where the list for the next column count starts, and how it is shown once it has painted. */
  const pending = useRef<{ columns: HomeColumns; offset: number; then: "fade" | "live" } | null>(null);
  const waiting = useRef<(() => void) | null>(null);
  const frameAsked = useRef(0);
  /** Two frames on, unless something else is asked for by then. */
  function afterTwoFrames(then: () => void) {
    cancelAnimationFrame(frameAsked.current);
    frameAsked.current = requestAnimationFrame(() => {
      frameAsked.current = requestAnimationFrame(then);
    });
  }
  useEffect(
    () => () => {
      waiting.current?.();
      waiting.current = null;
      cancelAnimationFrame(frameAsked.current);
    },
    [],
  );

  function show(next: CardMorph | null) {
    morphing.current = next;
    setMorph(next);
  }
  function clearMorph(id: number) {
    if (morphing.current?.id === id) show(null);
  }
  /** The list shows again and what was drawn over it goes. */
  function uncover() {
    uncovering.current = true;
    const current = morphing.current;
    if (!current) {
      cancelAnimation(listShown);
      listShown.value = 1;
      return;
    }
    cancelAnimation(listShown);
    listShown.value = withTiming(1, FAST, (finished) => {
      "worklet";
      if (finished) scheduleOnRN(clearMorph, current.id);
    });
  }

  function hold(on: boolean) {
    pinchedAt.current = Date.now();
    setPinching(on);
  }

  function beginLive(x: number, y: number, start: number) {
    // A 3-finger system gesture (e.g. screenshot swipe) can cancel the pinch before this RN callback runs.
    if (!pinchOn.value) {
      hold(false);
      uncover();
      return;
    }
    hold(true);
    const { cards, layouts, frame, offset } = latest.current;
    if (cards.length === 0) return;
    const shape = frame();
    const now = offset();
    const offsets = layouts.map((each, index) => (index === start ? now : heldCardOffset(layouts[start]!, each, cards.length, now, { x, y }, shape)));
    const sight = cardsInSight(layouts, offsets, cards.length, shape);
    // A screenful at six across in all three grids is far fewer; this only guards against a freak frame.
    const kept = sight.length > MOST_MOVING ? sight.slice(0, MOST_MOVING) : sight;
    const id = ++morphs.current;
    uncovering.current = false;
    show({
      id,
      start,
      layouts,
      offsets,
      cards: kept.map((index) => ({ card: cards[index]!, index })),
      header: shape.header,
      level,
      onShown: () => {
        if (morphing.current?.id === id && !uncovering.current) listShown.value = 0;
      },
    });
  }

  /** The live pinch has settled at `target`: the list for it takes over under the covers. */
  function landLive(target: number) {
    hold(false);
    const current = morphing.current;
    if (!current) {
      uncover();
      return;
    }
    const next = HOME_COLUMN_CHOICES[target]!;
    if (target === latest.current.at) {
      uncover();
      return;
    }
    pending.current = { columns: next, offset: current.offsets[target]!, then: "live" };
    latest.current.onColumns(next);
  }

  /** A fade pinch went far enough: out, the next count in place, and in once it has painted. */
  function fadeTo(target: number, x: number, y: number) {
    const { cards, layouts, at, frame, offset } = latest.current;
    const next = HOME_COLUMN_CHOICES[target]!;
    if (target === at || cards.length === 0) {
      latest.current.onColumns(next);
      fade.reset();
      return;
    }
    triggerHaptic();
    const goal = heldCardOffset(layouts[at]!, layouts[target]!, cards.length, offset(), { x, y }, frame());
    fade.out(() => {
      pending.current = { columns: next, offset: goal, then: "fade" };
      latest.current.onColumns(next);
    });
  }

  // Each column count gets a list of its own, made already scrolled to where it belongs.
  const opening = useMemo(() => {
    const asked = pending.current;
    if (asked?.columns !== columns) return null;
    return { offset: asked.offset, ...cardOpening(layout, cards.length, asked.offset, latest.current.frame().header) };
  }, [columns]);

  useLayoutEffect(() => {
    const asked = pending.current;
    if (asked?.columns !== columns) {
      across.value = at;
      return;
    }
    pending.current = null;
    across.value = at;
    waiting.current?.();
    const ids = [CARDS_PAINTED];
    // The covers drawn over the list: a pinch that starts meanwhile draws its own, which this must leave alone.
    const landing = morphing.current?.id;
    if (asked.then === "live") {
      if (landing !== undefined) {
        const shape = latest.current.frame();
        for (const index of cardsInSight([layout], [asked.offset], cards.length, shape)) {
          const cover = cards[index]?.cover;
          if (cover) ids.push(cover.id);
        }
      }
    }
    waiting.current = whenDrawn(ids, asked.then === "live" ? LIVE_PATIENCE_MS : FADE_PATIENCE_MS, () => {
      waiting.current = null;
      // The list was told where to start. This is the second telling, by where it really has the row now.
      const shown = list.current;
      if (opening && shown) {
        const top = shown.getLayout(opening.index);
        if (top) shown.scrollToOffset({ offset: top.y + shown.getFirstItemOffset() + opening.into, animated: false });
      }
      if (asked.then === "fade") afterTwoFrames(fade.fadeIn);
      else afterTwoFrames(() => morphing.current?.id === landing && uncover());
    });
  }, [columns]);

  const claim = (event: { numberOfTouches: number; handlerTag: number }) => {
    "worklet";
    if (event.numberOfTouches === 2) GestureStateManager.activate(event.handlerTag);
    else if (pinchOn.value && event.numberOfTouches > 2) GestureStateManager.deactivate(event.handlerTag);
  };
  const pinch = usePinchGesture({
    enabled,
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
      stepScale.value = 1;
      if (fading.value) {
        scheduleOnRN(hold, true);
        return;
      }
      cancelAnimation(level);
      began.value = across.value;
      level.value = across.value;
      scheduleOnRN(beginLive, event.focalX, event.focalY, across.value);
    },
    onUpdate: (event) => {
      if (!pinchOn.value || event.numberOfPointers < 2) return;
      if (fading.value) {
        if (fade.busy.value) return;
        const step = fadeStep(event.scale, stepScale.value);
        if (step === 0) return;
        stepScale.value = event.scale;
        const target = clamp(across.value + step, 0, covers.length - 1);
        if (target === across.value) return;
        across.value = target;
        scheduleOnRN(fadeTo, target, event.focalX, event.focalY);
        return;
      }
      level.value = levelAt(covers, covers[began.value]! * event.scale);
    },
    onDeactivate: () => {
      if (!pinchOn.value) return;
      pinchOn.value = false;
      if (fading.value) {
        scheduleOnRN(hold, false);
        return;
      }
      const target = snapLevel(began.value, level.value, covers.length);
      across.value = target;
      if (target !== began.value) scheduleOnRN(tick);
      level.value = withSpring(target, SPRING.pinch, (finished) => {
        if (finished) scheduleOnRN(landLive, target);
      });
    },
  });

  const listStyle = useAnimatedStyle(() => ({
    opacity: fade.opacity.value * listShown.value,
    transform: [{ scale: fade.scale.value }],
  }));

  return {
    layout,
    list,
    /** The list's `key`, and with `startAt` how a fresh one begins where the last one was. */
    listKey: columns,
    startAt: {
      initialScrollIndex: opening ? opening.index : undefined,
      initialScrollIndexParams: opening ? { viewOffset: opening.into } : undefined,
    },
    onListLoad: () => markDrawn(CARDS_PAINTED),
    pinch,
    pinching,
    listStyle,
    /** To draw over the list with `CardMorph`, while there is one. */
    morph,
    /** Fingers leaving a pinch must not count as a tap on whatever is under them. */
    justPinched: () => Date.now() - pinchedAt.current < AFTER_PINCH_MS,
  };
}

function tick() {
  triggerHaptic();
}
