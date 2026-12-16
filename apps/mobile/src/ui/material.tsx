/**
 * The Material 3 look's own controls (docs/DESIGN.md §8.3), after m3.material.io's specs: the switch, segmented
 * buttons, the checkbox, the navigation bar, icon buttons and text buttons. Presses show Android's ripple in the content's color at
 * Material's pressed state layer (10 %).
 */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { PressableAndroidRippleConfig, StyleProp, ViewInstance, ViewStyle } from "react-native";
import Animated, { FadeIn, interpolate, interpolateColor, useAnimatedStyle, useSharedValue, withTiming, ZoomIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withAlpha } from "../core/material-color";
import type { MaterialScheme } from "../core/material-color";
import { rememberAnchor } from "./anchor";
import { CheckIcon, DropDownIcon } from "./icons";
import { useLook } from "./look";
import { M3 } from "./motion";
import { Text } from "./text";
import { bars, TOUCH, useMaterial } from "./theme";

/** Material's pressed state layer, drawn by Android's ripple. */
export const PRESSED = 0.1;

export function ripple(content: string, borderless = false, radius?: number): PressableAndroidRippleConfig {
  return { color: withAlpha(content, PRESSED), borderless, radius };
}

/** A filled button that is off: its container is the text color at 12 % and its label at 38 %, whatever it was filled with. */
export const offButton = (scheme: MaterialScheme) => ({ fill: withAlpha(scheme.onSurface, 0.12), ink: withAlpha(scheme.onSurface, 0.38) });

/** Timing for a control's own change of state; nothing moves with the phone's animations off. */
function useTiming() {
  const { still } = useLook();
  return still ? { duration: 0 } : M3.standard;
}

// Switch: a 52 × 32 track; the handle is 16 dp off, 24 dp on and 28 dp while pressed, with a check when on.
const TRACK = { width: 52, height: 32 };
const BORDER = 2;
const HANDLE = { off: 16, on: 24, pressed: 28 };

export function MaterialSwitch({ label, value, onChange, disabled }: { label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const m = useMaterial();
  const timing = useTiming();
  const on = useSharedValue(value ? 1 : 0);
  const pressed = useSharedValue(0);
  useEffect(() => {
    on.value = withTiming(value ? 1 : 0, timing);
  }, [value]);
  const colors = { track: [m.surfaceContainerHighest, m.primary], border: [m.outline, m.primary], handle: [m.outline, m.onPrimary], held: [m.onSurfaceVariant, m.primaryContainer] };
  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], colors.track),
    borderColor: interpolateColor(on.value, [0, 1], colors.border),
  }));
  const handle = useAnimatedStyle(() => {
    const rest = HANDLE.off + (HANDLE.on - HANDLE.off) * on.value;
    const size = rest + (HANDLE.pressed - rest) * pressed.value;
    // The handle's middle is 16 dp in from the track's end it rests at.
    const middle = TRACK.height / 2 + (TRACK.width - TRACK.height) * on.value - BORDER;
    return {
      width: size,
      height: size,
      borderRadius: size / 2,
      transform: [{ translateX: middle - size / 2 }],
      backgroundColor: interpolateColor(pressed.value, [0, 1], [
        interpolateColor(on.value, [0, 1], colors.handle),
        interpolateColor(on.value, [0, 1], colors.held),
      ]),
    };
  });
  const tick = useAnimatedStyle(() => ({ opacity: interpolate(on.value, [0.5, 1], [0, 1], "clamp") }));
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={8}
      onPressIn={() => (pressed.value = withTiming(1, timing))}
      onPressOut={() => (pressed.value = withTiming(0, timing))}
      onPress={() => onChange(!value)}
      style={disabled && styles.off}
    >
      <Animated.View style={[styles.track, track]}>
        <Animated.View style={[styles.handle, handle]}>
          <Animated.View style={tick}>
            <CheckIcon color={m.onPrimaryContainer} size={16} strokeWidth={2.4} />
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}

export interface MaterialSegment<T> {
  value: T;
  label: string;
  spoken?: string;
  icon?: (color: string) => ReactNode;
  disabled?: boolean;
}

const CHECK = 18;
const CHECK_GAP = 8;

/**
 * Segmented buttons: one outlined pill split into options, the chosen one filled with the secondary container and
 * marked with a check. A worded option keeps room for the check either way, so choosing one moves no other.
 */
export function MaterialSegmented<T extends string>({
  label,
  value,
  options,
  onChange,
  dense,
  stretch,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<MaterialSegment<T>>;
  onChange: (value: T) => void;
  dense?: boolean;
  /** Fills the width it is given, the options sharing it equally. */
  stretch?: boolean;
}) {
  const m = useMaterial();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { borderColor: m.outline }, stretch && styles.stretch]}>
      {options.map((option, index) => {
        const on = option.value === value;
        const ink = option.disabled ? withAlpha(m.onSurface, 0.38) : on ? m.onSecondaryContainer : m.onSurface;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.spoken ?? option.label}
            accessibilityState={{ checked: on, disabled: option.disabled }}
            disabled={option.disabled}
            android_ripple={ripple(ink)}
            onPress={() => onChange(option.value)}
            style={[
              styles.segment,
              dense && styles.denseSegment,
              stretch && styles.share,
              index > 0 && { borderLeftWidth: 1, borderLeftColor: m.outline },
              on && { backgroundColor: m.secondaryContainer },
            ]}
          >
            {option.icon ? (
              option.icon(ink)
            ) : (
              <>
                {on ? (
                  <Animated.View entering={ZoomIn.duration(200)} style={styles.check}>
                    <CheckIcon color={ink} size={CHECK} />
                  </Animated.View>
                ) : (
                  <View style={styles.halfRoom} />
                )}
                <Text numberOfLines={1} style={[styles.segmentLabel, { color: ink }]}>
                  {option.label}
                </Text>
                {on ? null : <View style={styles.halfRoom} />}
              </>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

/** The checkbox: an 18 dp box with a 2 dp edge, filled with primary and ticked when checked. */
export function MaterialCheckboxMark({ checked, pressed, disabled }: { checked: boolean; pressed?: boolean; disabled?: boolean }) {
  const m = useMaterial();
  const edge = checked ? m.primary : m.onSurfaceVariant;
  return (
    <View style={[styles.checkArea, pressed && { backgroundColor: withAlpha(checked ? m.primary : m.onSurface, PRESSED) }, disabled && styles.off]}>
      <View style={[styles.box, { borderColor: edge }, checked && { backgroundColor: m.primary }]}>
        {checked ? (
          <Animated.View entering={FadeIn.duration(100)}>
            <CheckIcon color={m.onPrimary} size={14} strokeWidth={3} />
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * A filter chip that opens a menu: 32 dp, outlined while it filters nothing, filled with the secondary container and
 * naming its value once it does.
 */
export function FilterChip({
  label,
  accessibilityLabel,
  on,
  disabled,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  on?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const m = useMaterial();
  const chip = useRef<ViewInstance>(null);
  const ink = disabled ? withAlpha(m.onSurface, 0.38) : on ? m.onSecondaryContainer : m.onSurfaceVariant;
  const edge = on ? m.secondaryContainer : disabled ? withAlpha(m.onSurface, 0.12) : m.outlineVariant;
  return (
    <Pressable
      ref={chip}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      android_ripple={ripple(ink)}
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={() => {
        rememberAnchor(chip.current);
        onPress();
      }}
      style={[styles.chip, { borderColor: edge }, on && { backgroundColor: m.secondaryContainer }]}
    >
      <Text numberOfLines={1} style={[styles.textLabel, { color: ink }]}>
        {label}
      </Text>
      <DropDownIcon filled color={ink} size={18} />
    </Pressable>
  );
}

/** A 48 dp round button holding one icon. */
export function IconButton({
  label,
  icon,
  onPress,
  disabled,
  color,
}: {
  label: string;
  icon: (color: string) => ReactNode;
  onPress: () => void;
  disabled?: boolean;
  /** The icon's color; the standard is on-surface-variant. */
  color?: string;
}) {
  const m = useMaterial();
  const ink = disabled ? withAlpha(m.onSurface, 0.38) : (color ?? m.onSurfaceVariant);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      android_ripple={ripple(ink, true, 20)}
      onPress={onPress}
      style={styles.iconButton}
    >
      {icon(ink)}
    </Pressable>
  );
}

/** Material's text button: a label in the primary colour (or the error colour for a step that can't be undone). */
export function MaterialTextButton({
  label,
  onPress,
  disabled,
  danger,
  color,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** In place of primary, such as a snackbar's inverse primary. */
  color?: string;
}) {
  const m = useMaterial();
  const ink = disabled ? withAlpha(m.onSurface, 0.38) : danger ? m.error : (color ?? m.primary);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      android_ripple={ripple(ink)}
      hitSlop={4}
      onPress={onPress}
      style={styles.textButton}
    >
      <Text style={[styles.textLabel, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

export interface NavItem {
  key: string;
  label: string;
  icon: (color: string) => ReactNode;
  current: boolean;
  onPress: () => void;
}

/**
 * The navigation bar: 80 dp on the surface container, each destination an icon over its label, the current one with
 * a pill-shaped indicator that grows out from its middle.
 */
export function MaterialNavBar({ items, style }: { items: NavItem[]; style?: StyleProp<ViewStyle> }) {
  const m = useMaterial();
  const insets = useSafeAreaInsets();
  return (
    <View accessibilityRole="tablist" style={[styles.nav, { backgroundColor: m.surfaceContainer, paddingBottom: insets.bottom }, style]}>
      {items.map((item) => (
        <NavDestination key={item.key} item={item} />
      ))}
    </View>
  );
}

function NavDestination({ item }: { item: NavItem }) {
  const m = useMaterial();
  const { still } = useLook();
  const [pressed, setPressed] = useState(false);
  const shown = useSharedValue(item.current ? 1 : 0);
  useEffect(() => {
    shown.value = withTiming(item.current ? 1 : 0, still ? { duration: 0 } : item.current ? M3.enter : M3.exit);
  }, [item.current]);
  const indicator = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scaleX: 0.4 + 0.6 * shown.value }] }));
  const icon = item.current ? m.onSecondaryContainer : m.onSurfaceVariant;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={item.label}
      accessibilityState={{ selected: item.current }}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={item.onPress}
      style={styles.destination}
    >
      <View style={styles.indicatorSlot}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.indicator, { backgroundColor: m.secondaryContainer }, indicator]} />
        {pressed ? <View style={[StyleSheet.absoluteFill, styles.indicator, { backgroundColor: withAlpha(m.onSurface, PRESSED) }]} /> : null}
        {item.icon(icon)}
      </View>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={[styles.navLabel, { color: item.current ? m.onSurface : m.onSurfaceVariant }]}>
        {item.label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  off: { opacity: 0.38 },
  track: { width: TRACK.width, height: TRACK.height, borderRadius: TRACK.height / 2, borderWidth: BORDER, justifyContent: "center" },
  handle: { position: "absolute", left: 0, alignItems: "center", justifyContent: "center" },
  segmented: { flexDirection: "row", height: 40, borderWidth: 1, borderRadius: 20, overflow: "hidden" },
  stretch: { alignSelf: "stretch" },
  segment: { flexDirection: "row", alignItems: "center", justifyContent: "center", minWidth: TOUCH + 4, paddingHorizontal: 12 },
  denseSegment: { minWidth: TOUCH, paddingHorizontal: 10 },
  share: { flex: 1, paddingHorizontal: 8 },
  check: { marginRight: CHECK_GAP },
  halfRoom: { width: (CHECK + CHECK_GAP) / 2 },
  segmentLabel: { fontSize: 14, fontWeight: "500" },
  checkArea: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  box: { width: 18, height: 18, borderRadius: 2, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  chip: { height: 32, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 16, paddingRight: 8, borderRadius: 8, borderWidth: 1, overflow: "hidden" },
  iconButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  textButton: { height: 40, minWidth: 48, paddingHorizontal: 12, borderRadius: 20, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  textLabel: { fontSize: 14, lineHeight: 20, fontWeight: "500", letterSpacing: 0.1 },
  nav: { flexDirection: "row", minHeight: bars.materialTabs },
  destination: { flex: 1, minHeight: bars.materialTabs, alignItems: "center", paddingTop: 12, paddingBottom: 16, gap: 4 },
  indicatorSlot: { width: 64, height: 32, alignItems: "center", justifyContent: "center" },
  indicator: { borderRadius: 16 },
  navLabel: { fontSize: 12, fontWeight: "500" },
});
