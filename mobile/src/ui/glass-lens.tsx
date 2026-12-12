/**
 * The lens of the PC's GlassTabs (src/components/liquid-glass/glass-tabs.tsx and glass-lens.tsx): a frosted pill on
 * the chosen option that slides to a new one on a spring, turning to clear glass on the way and swelling while it
 * travels or is held, and that a finger can drag along the options. It lights up briefly as it lands.
 */
import { useEffect, useRef, useState } from "react";
import { usePanGesture } from "react-native-gesture-handler";
import { useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useLook } from "./look";
import { GLASS_SPRING } from "./motion";

export interface Spot {
  x: number;
  width: number;
}

// While travelling or held the lens is this much wider and taller (TRAVEL_W and TRAVEL_H in glass-lens.tsx).
const TRAVEL_W = 0.12;
const TRAVEL_H = 0.35;
// It stays clear until it is this close to its option, as a share of the option's width.
const LANDED = 0.06;

export function useSlidingLens({
  spots,
  index,
  onPick,
  enabled = true,
}: {
  /** Where each option is along the track. */
  spots: readonly Spot[];
  index: number;
  onPick: (index: number) => void;
  enabled?: boolean;
}) {
  const { still } = useLook();
  const here = spots[index];
  const x = useSharedValue(here?.x ?? 0);
  const width = useSharedValue(here?.width ?? 0);
  const goal = useSharedValue(here?.x ?? 0);
  const open = useSharedValue(0);
  const placed = useRef(false);
  const travelling = useSharedValue(false);
  const onLens = useSharedValue(false);
  const dragging = useSharedValue(false);
  const all = useSharedValue<readonly Spot[]>(spots);
  const [held, setHeld] = useState(false);
  const [moving, setMoving] = useState(false);
  const [flash, setFlash] = useState(0);
  // The option the lens sits on, whose label is drawn on it: the old one until a slide lands on the new one.
  const [resting, setResting] = useState(index);
  const [touch, setTouch] = useState({ x: 0, y: 0 });
  const heldNow = useRef(false);
  heldNow.current = held;
  const pick = useRef(onPick);
  pick.current = onPick;

  const spotsKey = spots.map((spot) => `${Math.round(spot.x)}:${Math.round(spot.width)}`).join(",");
  const lastIndex = useRef(index);

  useEffect(() => {
    all.value = spots;
    if (!here) return;
    const changed = lastIndex.current !== index;
    lastIndex.current = index;
    goal.value = here.x;
    if (dragging.value) return;
    const far = Math.abs(x.value - here.x) > here.width * LANDED;
    if (!placed.current || still || !changed || !far) {
      placed.current = here.width > 0;
      setResting(index);
      x.value = still || !changed ? here.x : withSpring(here.x, GLASS_SPRING.slide);
      width.value = still || !changed ? here.width : withSpring(here.width, GLASS_SPRING.slide);
      return;
    }
    travelling.value = true;
    setMoving(true);
    x.value = withSpring(here.x, GLASS_SPRING.slide);
    width.value = withSpring(here.width, GLASS_SPRING.slide);
  }, [index, spotsKey, still]);

  const land = () => {
    setMoving(false);
    setResting(lastIndex.current);
    if (!heldNow.current) setFlash((count) => count + 1);
  };
  useAnimatedReaction(
    () => travelling.value && Math.abs(x.value - goal.value) <= Math.max(1, width.value * LANDED),
    (landed) => {
      if (!landed) return;
      travelling.value = false;
      scheduleOnRN(land);
    },
  );

  const opened = held || moving;
  useEffect(() => {
    open.value = still ? (opened ? 1 : 0) : withSpring(opened ? 1 : 0, GLASS_SPRING.press);
  }, [opened, still, open]);

  const hold = (atX: number, atY: number) => {
    setTouch({ x: atX, y: atY });
    setHeld(true);
  };
  const letGo = () => setHeld(false);
  const dropAt = (chosen: number) => {
    setHeld(false);
    const spot = all.value[chosen];
    if (!spot) return;
    goal.value = spot.x;
    if (Math.abs(x.value - spot.x) > spot.width * LANDED) {
      travelling.value = true;
      setMoving(true);
    } else {
      setFlash((count) => count + 1);
    }
    x.value = withSpring(spot.x, GLASS_SPRING.slide);
    width.value = withSpring(spot.width, GLASS_SPRING.slide);
    if (chosen !== lastIndex.current) pick.current(chosen);
  };

  const drag = usePanGesture({
    enabled: enabled && spots.length > 1,
    activeOffsetX: [-6, 6],
    failOffsetY: [-12, 12],
    onBegin: (event) => {
      onLens.value = event.x >= x.value - 4 && event.x <= x.value + width.value + 4;
      if (onLens.value) scheduleOnRN(hold, event.absoluteX, event.absoluteY);
    },
    onActivate: () => {
      if (onLens.value) dragging.value = true;
    },
    onUpdate: (event) => {
      if (!dragging.value) return;
      const spots = all.value;
      const first = spots[0];
      const last = spots[spots.length - 1];
      if (!first || !last) return;
      // The option nearest the finger sets the lens's width as it goes.
      let near = first;
      for (const spot of spots) if (Math.abs(spot.x + spot.width / 2 - event.x) < Math.abs(near.x + near.width / 2 - event.x)) near = spot;
      width.value = withSpring(near.width, GLASS_SPRING.drag);
      const left = Math.min(Math.max(event.x - near.width / 2, first.x), last.x + last.width - near.width);
      x.value = withSpring(left, GLASS_SPRING.drag);
    },
    onFinalize: () => {
      if (dragging.value) {
        dragging.value = false;
        const spots = all.value;
        const middle = x.value + width.value / 2;
        let chosen = 0;
        spots.forEach((spot, at) => {
          const best = spots[chosen]!;
          if (Math.abs(spot.x + spot.width / 2 - middle) < Math.abs(best.x + best.width / 2 - middle)) chosen = at;
        });
        scheduleOnRN(dropAt, chosen);
      } else if (onLens.value) {
        scheduleOnRN(letGo);
      }
      onLens.value = false;
    },
  });

  const lensStyle = useAnimatedStyle(() => ({
    width: width.value,
    transform: [{ translateX: x.value }, { scaleX: 1 + TRAVEL_W * open.value }, { scaleY: 1 + TRAVEL_H * open.value }],
  }));
  /** What is drawn on the resting pill (the chosen option's label), which fades as the lens clears. */
  const frontStyle = useAnimatedStyle(() => ({
    width: width.value,
    opacity: Math.max(0, 1 - open.value * 1.4),
    transform: [{ translateX: x.value }],
  }));

  return { drag, lensStyle, frontStyle, resting, glass: { pressed: opened, flash, touch } };
}
