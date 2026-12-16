/**
 * The PC's Liquid Glass switch (src/components/liquid-glass/controls/Switch.tsx): a white frosted knob that turns to
 * a larger clear lens while it is held or crosses the track, follows a drag, toggles the way it is flicked, and
 * lands with a little bounce.
 */
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Backdrop, Glass, useGlassRail } from "./glass";
import { useLook } from "./look";
import { glassSpring } from "./motion";
import { useColors } from "./theme";

// Design units: a 60-unit-tall track with a 51-unit knob (iOS proportions), drawn 31 dp tall.
const UNIT = 31 / 60;
const TRACK = { width: 137 * UNIT, height: 60 * UNIT };
const KNOB = { width: 81 * UNIT, height: 51 * UNIT };
const PAD = (TRACK.height - KNOB.height) / 2;
const TRAVEL = TRACK.width - KNOB.width - 2 * PAD;
/** The held lens is this much larger than the knob at rest. */
const LENS_SCALE = 1.55;
const LENS = { width: KNOB.width * LENS_SCALE, height: KNOB.height * LENS_SCALE };
/** Let go while moving at least this fast (dp per s) and it goes the way it was flicked (FLICK in Switch.tsx). */
const FLICK = 110;
const KNOB_BOUNCE = 0.3;
const SETTLE = glassSpring(15, 1 - KNOB_BOUNCE);
const FOLLOW = glassSpring(40, 1);
const WHITE = { color: "#ffffff", strength: 1, edge: "#e9ebef" };

export function GlassSwitch({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  const rail = useGlassRail();
  const { still } = useLook();
  const pos = useSharedValue(value ? 1 : 0);
  const start = useSharedValue(0);
  const moved = useSharedValue(false);
  const speed = useSharedValue(0);
  const [held, setHeld] = useState(false);
  const [crossing, setCrossing] = useState(false);
  const [touch, setTouch] = useState({ x: 0, y: 0 });
  const goal = useSharedValue(value ? 1 : 0);
  const current = useRef(value);
  current.current = value;
  // The gestures keep the functions of the render that made them, so the latest onChange is read through a ref.
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    // Read back on this thread, a shared value can still hold what it had before this write.
    const target = value ? 1 : 0;
    goal.value = target;
    pos.value = still ? target : withSpring(target, SETTLE);
  }, [value, still, pos, goal]);

  // The knob swells into the clear lens while it crosses the track by itself, then settles.
  useAnimatedReaction(
    () => !moved.value && Math.abs(pos.value - goal.value) > 0.08,
    (now, before) => {
      if (before !== null && now !== before) scheduleOnRN(setCrossing, now);
    },
  );

  const toggle = (next: boolean) => {
    if (next !== current.current) change.current(next);
  };
  // Refs read inside a gesture are copies made when it was set up; this one reads the live value.
  const flip = () => toggle(!current.current);
  const hold = (x: number, y: number) => {
    setTouch({ x, y });
    setHeld(true);
  };

  const drag = usePanGesture({
    enabled: !disabled,
    activeOffsetX: [-3, 3],
    failOffsetY: [-10, 10],
    onBegin: (event) => {
      start.value = pos.value;
      scheduleOnRN(hold, event.absoluteX, event.absoluteY);
    },
    onActivate: () => {
      moved.value = true;
    },
    onUpdate: (event) => {
      if (!moved.value) return;
      speed.value = event.velocityX;
      pos.value = withSpring(Math.min(1, Math.max(0, start.value + event.translationX / TRAVEL)), FOLLOW);
    },
    onFinalize: (event) => {
      scheduleOnRN(setHeld, false);
      if (!moved.value) {
        // A touch that never became a drag leaves the knob on its way to the value, whatever a tap made it.
        pos.value = withSpring(goal.value, SETTLE);
        return;
      }
      moved.value = false;
      // Taken by something else (a scroll): nothing is toggled, and the knob goes back.
      const next = event.canceled ? start.value > 0.5 : Math.abs(speed.value) >= FLICK ? speed.value > 0 : pos.value > 0.5;
      goal.value = next ? 1 : 0;
      pos.value = withSpring(goal.value, SETTLE);
      scheduleOnRN(toggle, next);
    },
  });
  const tap = useTapGesture({
    enabled: !disabled,
    onDeactivate: (event) => {
      if (!event.canceled) scheduleOnRN(flip);
    },
  });
  const gesture = useCompetingGestures(drag, tap);

  const fill = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, pos.value)) }));
  // The view is the lens's size, centred on the knob; the glass inside it grows from the knob to fill it.
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: PAD + pos.value * TRAVEL - (LENS.width - KNOB.width) / 2 }] }));

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="switch"
        accessibilityLabel={label}
        accessibilityState={{ checked: value, disabled }}
        accessibilityActions={[{ name: "activate" }]}
        onAccessibilityAction={() => {
          if (!disabled) toggle(!value);
        }}
        style={[styles.track, disabled && styles.off]}
        hitSlop={8}
      >
        <Backdrop active style={[StyleSheet.absoluteFill, styles.rounded, { backgroundColor: rail.off }]}>
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: rail.on }, fill]} />
        </Backdrop>
        <Animated.View style={[styles.knob, knob]} pointerEvents="none">
          <Glass
            lens
            radius={LENS.height / 2}
            rest={KNOB}
            tint={WHITE}
            ground={colors.sunken}
            pressed={held || crossing}
            touch={touch}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  track: { width: TRACK.width, height: TRACK.height },
  rounded: { borderRadius: TRACK.height / 2, overflow: "hidden" },
  knob: { position: "absolute", left: 0, top: PAD - (LENS.height - KNOB.height) / 2, width: LENS.width, height: LENS.height },
  off: { opacity: 0.4 },
});
