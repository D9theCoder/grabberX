/**
 * The PC's checkbox (src/components/liquid-glass/controls/Checkbox.tsx), with its sizes and springs: a glass cap a
 * fifth larger than the box, a fill and a check stroke that draws itself in, and a cap that swells while pressed. The
 * cap is drawn, not refracted: at this size the PC's bend amounts to the box reaching the cap's edge.
 */
import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, useColorScheme, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import Svg, { Path } from "react-native-svg";
import { GLASS_BLUE } from "./glass";
import { useLook } from "./look";
import { MaterialCheckboxMark } from "./material";
import { glassSpring, GLASS_SPRING } from "./motion";
import { TOUCH } from "./theme";

const BOX = 22;
/** The cap overhangs the box. */
const CAP = 1.2;
const SWELL = 1.18;
const CAP_SIZE = BOX * CAP;
const FILL = glassSpring(18, 1);
// In hundredths of the box, around its middle.
const CHECK = "M-27 2L-8 20L29-20";
const STROKE = 13;
// Where the stroke starts and ends across the cap, in points: the wipe that draws it in runs between them.
const TICK_START = ((60 - 27 - STROKE / 2) / 120) * CAP_SIZE;
const TICK_END = ((60 + 29 + STROKE / 2) / 120) * CAP_SIZE;

// Hoisted so recycled list rows never hand LinearGradient new arrays and trigger native shader rebuilds.
const DARK_SHEEN = ["rgba(255,255,255,0.08)", "rgba(255,255,255,0)", "rgba(255,255,255,0.04)"] as const;
const LIGHT_SHEEN = ["rgba(255,255,255,0.05)", "rgba(255,255,255,0)", "rgba(255,255,255,0.45)"] as const;
const SHEEN_LOCATIONS = [0, 0.5, 1] as const;

// One element for every box, whose props never change. Animating the path itself (its dash offset) had Reanimated
// hand the SVG its props again on every frame a list scrolled, and each time the SVG painted and uploaded a new bitmap.
const TICK = (
  <Svg width={CAP_SIZE} height={CAP_SIZE} viewBox="-60 -60 120 120" style={StyleSheet.absoluteFill}>
    <Path d={CHECK} stroke="#ffffff" strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </Svg>
);

export interface CheckboxMarkProps {
  checked: boolean;
  pressed?: boolean;
  disabled?: boolean;
  /** What it ticks, in a list that recycles its rows. */
  subject?: string;
  /** Passed from a list's shared skin so every row doesn't subscribe to the colour scheme and look. */
  dark?: boolean;
  still?: boolean;
}

/**
 * The box as it looks. Its owner handles the touches and says when it is `pressed`. `subject` is what it ticks: when a
 * recycled list row hands it another one, it shows that one's state at once instead of animating from the last.
 *
 * Scrolling recycles these by the dozen, so a resting box holds plain views (no Reanimated worklets, no boxShadow blur
 * pass, and no SVG bitmap while unchecked). The animated cap mounts only while pressed or toggling.
 */
export function CheckboxMark(props: CheckboxMarkProps) {
  // Material's checkbox is plain views already.
  if (useLook().material) return <MaterialCheckboxMark checked={props.checked} pressed={props.pressed} disabled={props.disabled} />;
  if (props.dark !== undefined && props.still !== undefined) {
    return (
      <CheckboxCap
        checked={props.checked}
        pressed={props.pressed ?? false}
        disabled={props.disabled}
        subject={props.subject}
        dark={props.dark}
        still={props.still}
      />
    );
  }
  return <ThemedCheckboxMark {...props} />;
}

function ThemedCheckboxMark({ dark: darkProp, still: stillProp, ...props }: CheckboxMarkProps) {
  const dark = useColorScheme() === "dark";
  const { still } = useLook();
  return <CheckboxCap {...props} pressed={props.pressed ?? false} dark={darkProp ?? dark} still={stillProp ?? still} />;
}

function CheckboxCap({
  checked,
  pressed,
  disabled,
  subject,
  dark,
  still,
}: {
  checked: boolean;
  pressed: boolean;
  disabled?: boolean;
  subject?: string;
  dark: boolean;
  still: boolean;
}) {
  const prev = useRef({ subject, checked });
  const [animating, setAnimating] = useState(false);
  const recycled = prev.current.subject !== subject;
  const toggled = !recycled && prev.current.checked !== checked;
  const live = !still && (pressed || toggled || (animating && !recycled));
  const initialChecked = toggled ? prev.current.checked : checked;

  useEffect(() => {
    prev.current = { subject, checked };
    if (still || recycled) {
      if (animating) setAnimating(false);
    } else if ((pressed || toggled) && !animating) {
      setAnimating(true);
    }
  }, [subject, checked, pressed, still, recycled, toggled, animating]);

  const settle = useCallback(() => setAnimating(false), []);

  if (!live) {
    return (
      <View style={[styles.mark, disabled && styles.off]} pointerEvents="none">
        <View style={[styles.cap, styles.glass, checked ? styles.checkedFill : dark ? styles.darkFill : styles.lightFill]}>
          <LinearGradient colors={dark ? DARK_SHEEN : LIGHT_SHEEN} locations={SHEEN_LOCATIONS} style={StyleSheet.absoluteFill} />
          {checked ? <View style={[styles.rim, dark ? styles.darkRim : styles.lightRim]} /> : null}
          {checked ? TICK : null}
        </View>
      </View>
    );
  }

  return (
    <AnimatedCheckboxCap
      key={subject}
      checked={checked}
      initialChecked={initialChecked}
      pressed={pressed}
      disabled={disabled}
      dark={dark}
      onSettled={settle}
    />
  );
}

function AnimatedCheckboxCap({
  checked,
  initialChecked,
  pressed,
  disabled,
  dark,
  onSettled,
}: {
  checked: boolean;
  initialChecked: boolean;
  pressed: boolean;
  disabled?: boolean;
  dark: boolean;
  onSettled: () => void;
}) {
  const fill = useSharedValue(initialChecked ? 1 : 0);
  const press = useSharedValue(0);
  const fillActive = useSharedValue(checked !== initialChecked);
  const pressActive = useSharedValue(pressed);
  const pressedSV = useSharedValue(pressed);
  const lastFill = useRef(initialChecked ? 1 : 0);
  const lastPress = useRef(0);
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const finish = useCallback(() => settledRef.current(), []);

  useEffect(() => {
    const target = checked ? 1 : 0;
    if (lastFill.current === target) {
      fillActive.value = false;
      return;
    }
    lastFill.current = target;
    fillActive.value = true;
    fill.value = withSpring(target, FILL, (finished) => {
      "worklet";
      if (!finished) return;
      fillActive.value = false;
      if (!pressActive.value && !pressedSV.value) scheduleOnRN(finish);
    });
  }, [checked, fill, fillActive, pressActive, pressedSV, finish]);

  useEffect(() => {
    pressedSV.value = pressed;
    const target = pressed ? 1 : 0;
    if (lastPress.current === target) {
      pressActive.value = false;
      return;
    }
    lastPress.current = target;
    pressActive.value = true;
    press.value = withSpring(target, GLASS_SPRING.press, (finished) => {
      "worklet";
      if (!finished) return;
      pressActive.value = false;
      if (!fillActive.value && !pressedSV.value) scheduleOnRN(finish);
    });
  }, [pressed, press, fillActive, pressActive, pressedSV, finish]);

  const swell = useAnimatedStyle(() => ({ transform: [{ scale: 1 + (SWELL - 1) * press.value }] }));
  const filled = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, fill.value)) }));
  // The tick draws itself in from the left: a window slides across it while the tick, inside, is held in place.
  const reveal = useAnimatedStyle(() => {
    const drawn = Math.min(1, Math.max(0, fill.value));
    const edge = TICK_START + (TICK_END - TICK_START) * drawn;
    return { opacity: drawn > 0.02 ? drawn : 0, transform: [{ translateX: edge - CAP_SIZE }] };
  });
  const hold = useAnimatedStyle(() => {
    const drawn = Math.min(1, Math.max(0, fill.value));
    return { transform: [{ translateX: CAP_SIZE - (TICK_START + (TICK_END - TICK_START) * drawn) }] };
  });

  return (
    <View style={[styles.mark, disabled && styles.off]} pointerEvents="none">
      <Animated.View style={[styles.cap, swell]}>
        <View style={styles.glass}>
          <View style={[StyleSheet.absoluteFill, styles.box, dark ? styles.darkFill : styles.lightFill]} />
          <Animated.View style={[StyleSheet.absoluteFill, styles.checkedFill, filled]}>
            <View style={[styles.rim, dark ? styles.darkRim : styles.lightRim]} />
          </Animated.View>
          {/* The light the glass catches at the top, and the shade it keeps at the bottom. */}
          <LinearGradient colors={dark ? DARK_SHEEN : LIGHT_SHEEN} locations={SHEEN_LOCATIONS} style={StyleSheet.absoluteFill} />
        </View>
        <Animated.View style={[styles.window, reveal]}>
          <Animated.View style={[StyleSheet.absoluteFill, hold]}>{TICK}</Animated.View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  disabled,
  subject,
  dark,
  still,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** What it ticks, in a list that recycles its rows (CheckboxMark). */
  subject?: string;
  dark?: boolean;
  still?: boolean;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={() => onChange(!checked)}
      style={styles.target}
    >
      <CheckboxMark checked={checked} pressed={pressed} disabled={disabled} subject={subject} dark={dark} still={still} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  target: { width: TOUCH - 8, height: TOUCH, alignItems: "center", justifyContent: "center" },
  mark: { width: CAP_SIZE, height: CAP_SIZE },
  off: { opacity: 0.4 },
  cap: { width: CAP_SIZE, height: CAP_SIZE, borderRadius: CAP_SIZE * 0.3 },
  glass: { flex: 1, borderRadius: CAP_SIZE * 0.3, overflow: "hidden" },
  // An empty box has the PC's control grey for an edge. Filled with grey instead, it reads as switched off.
  box: { borderRadius: CAP_SIZE * 0.3 },
  darkFill: { backgroundColor: "rgba(255,255,255,0.06)", borderWidth: 1.5, borderColor: "#7c7c80" },
  lightFill: { backgroundColor: "#ffffff", borderWidth: 1.5, borderColor: "#8e8e93" },
  checkedFill: { backgroundColor: GLASS_BLUE },
  rim: { ...StyleSheet.absoluteFill, borderRadius: CAP_SIZE * 0.3, borderWidth: 1 },
  darkRim: { borderColor: "rgba(255,255,255,0.2)" },
  lightRim: { borderColor: "rgba(255,255,255,0.7)" },
  window: { ...StyleSheet.absoluteFill, overflow: "hidden" },
});
