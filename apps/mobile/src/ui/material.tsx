/**
 * The Material 3 Expressive look's own controls (docs/DESIGN.md §8.3), after m3.material.io and the tokens of Compose
 * Material 3 (core/expressive.ts): buttons whose corners answer the finger, connected button groups, the switch, the checkbox,
 * the navigation bar and icon buttons. Presses also show Android's ripple in the content's color at Material's pressed
 * state layer (10 %).
 */
import { createContext, useEffect, useRef } from "react";
import type { ReactNode, Ref } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { PressableAndroidRippleConfig, PressableProps, StyleProp, ViewInstance, ViewStyle } from "react-native";
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BUTTON, evenly, PIECE_GAP, pieceCorners, SPRINGS } from "../core/expressive";
import type { Corners } from "../core/expressive";
import { withAlpha } from "../core/material-color";
import type { MaterialScheme } from "../core/material-color";
import { rememberAnchor } from "./anchor";
import { CheckIcon, DropDownIcon } from "./icons";
import { useLook } from "./look";
import { Pop } from "./motion";
import { Text } from "./text";
import { bars, materialType, TOUCH, useMaterial } from "./theme";

/** Material's pressed state layer, drawn by Android's ripple. */
export const PRESSED = 0.1;

export function ripple(content: string, borderless = false, radius?: number): PressableAndroidRippleConfig {
  return { color: withAlpha(content, PRESSED), borderless, radius };
}

/** A filled button that is off: its container is the text color at 12 % and its label at 38 %, whatever it was filled with. */
export const offButton = (scheme: MaterialScheme) => ({ fill: withAlpha(scheme.onSurface, 0.12), ink: withAlpha(scheme.onSurface, 0.38) });

/** The chosen one of several that are off: still told apart from the others. */
const offChosen = (scheme: MaterialScheme) => ({ fill: withAlpha(scheme.onSurface, 0.38), ink: scheme.surface });

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A value that springs to `to` whenever it changes; at once with the phone's animations off. */
function useSprung(to: number, spring = SPRINGS.fast) {
  const { still } = useLook();
  const at = useSharedValue(to);
  useEffect(() => {
    at.value = still ? to : withSpring(to, spring);
  }, [to, still, at, spring]);
  return at;
}

/** 0 at rest and 1 under the finger, for a shape to follow. */
export function usePress() {
  const { still } = useLook();
  const press = useSharedValue(0);
  const to = (value: number) => () => {
    press.value = still ? value : withSpring(value, SPRINGS.fast);
  };
  return { press, onPressIn: to(1), onPressOut: to(0) };
}

/**
 * A control whose corners change under the finger, from `rest` to `pressed`, and spring to a new `rest` when what it shows
 * changes. It has a fill of its own, which clips the ripple.
 */
export function Morph({
  ref,
  rest,
  pressed,
  fill = "transparent",
  ink,
  style,
  children,
  onPressIn,
  onPressOut,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  ref?: Ref<ViewInstance>;
  rest: Corners;
  pressed: Corners;
  fill?: string;
  /** The colour of what is on it, which the ripple takes. */
  ink: string;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const finger = usePress();
  const { press } = finger;
  const topLeft = useSprung(rest.topLeft);
  const topRight = useSprung(rest.topRight);
  const bottomRight = useSprung(rest.bottomRight);
  const bottomLeft = useSprung(rest.bottomLeft);
  const { topLeft: tl, topRight: tr, bottomRight: br, bottomLeft: bl } = pressed;
  const shape = useAnimatedStyle(() => {
    const between = (from: number, to: number) => Math.max(0, from + (to - from) * press.value);
    return {
      borderTopLeftRadius: between(topLeft.value, tl),
      borderTopRightRadius: between(topRight.value, tr),
      borderBottomRightRadius: between(bottomRight.value, br),
      borderBottomLeftRadius: between(bottomLeft.value, bl),
    };
  }, [tl, tr, br, bl]);
  return (
    <AnimatedPressable
      ref={ref}
      android_ripple={ripple(ink)}
      {...props}
      onPressIn={(event) => {
        finger.onPressIn();
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        finger.onPressOut();
        onPressOut?.(event);
      }}
      style={[style, styles.clip, { backgroundColor: fill }, shape]}
    >
      {children}
    </AnimatedPressable>
  );
}

// Switch: a 52 × 32 track; the handle is 16 dp off, 24 dp on and 28 dp while pressed, with a check when on.
const TRACK = { width: 52, height: 32 };
const BORDER = 2;
const HANDLE = { off: 16, on: 24, pressed: 28 };

export function MaterialSwitch({ label, value, onChange, disabled }: { label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const m = useMaterial();
  const on = useSprung(value ? 1 : 0);
  // Colours never go past their end, as the handle does.
  const lit = useSprung(value ? 1 : 0, SPRINGS.effects);
  const finger = usePress();
  const { press } = finger;
  const colors = { track: [m.surfaceContainerHighest, m.primary], border: [m.outline, m.primary], handle: [m.outline, m.onPrimary] };
  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(lit.value, [0, 1], colors.track),
    borderColor: interpolateColor(lit.value, [0, 1], colors.border),
  }));
  const place = useAnimatedStyle(() => ({ transform: [{ translateX: (TRACK.width - TRACK.height) * on.value }] }));
  const handle = useAnimatedStyle(() => {
    const rest = HANDLE.off + (HANDLE.on - HANDLE.off) * on.value;
    return {
      transform: [{ scale: (rest + (HANDLE.pressed - rest) * press.value) / HANDLE.pressed }],
      backgroundColor: interpolateColor(lit.value, [0, 1], colors.handle),
    };
  });
  const tick = useAnimatedStyle(() => ({ opacity: lit.value }));
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={8}
      onPressIn={finger.onPressIn}
      onPressOut={finger.onPressOut}
      onPress={() => onChange(!value)}
      style={disabled && styles.off}
    >
      <Animated.View style={[styles.track, track]}>
        <Animated.View style={[styles.handlePlace, place]}>
          <Animated.View style={[styles.handle, handle]} />
          <Animated.View style={tick}>
            <CheckIcon color={m.primary} size={16} strokeWidth={2.4} />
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

/**
 * A connected button group, which took the place of segmented buttons: a piece for each option, a small gap between them, and
 * the chosen one filled and wholly round.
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
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.connected, stretch && styles.stretch]}>
      {options.map((option, index) => {
        const on = option.value === value;
        const face = option.disabled ? (on ? offChosen(m) : offButton(m)) : on ? { fill: m.primary, ink: m.onPrimary } : { fill: m.surfaceContainerHighest, ink: m.onSurfaceVariant };
        return (
          <Morph
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.spoken ?? option.label}
            accessibilityState={{ checked: on, disabled: option.disabled }}
            disabled={option.disabled}
            hitSlop={GROUP_SLOP}
            {...pieceCorners(index, options.length, BUTTON.small.height, on)}
            fill={face.fill}
            ink={face.ink}
            onPress={() => onChange(option.value)}
            style={[styles.piece, dense && styles.densePiece, stretch && styles.share]}
          >
            {option.icon ? (
              option.icon(face.ink)
            ) : (
              <Text numberOfLines={1} style={[materialType.labelLarge, { color: face.ink }]}>
                {option.label}
              </Text>
            )}
          </Morph>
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
        <Pop on={checked}>{checked ? <CheckIcon color={m.onPrimary} size={14} strokeWidth={3} /> : null}</Pop>
      </View>
    </View>
  );
}

/** A 32 dp chip: outlined with small corners, and filled and wholly round once it is chosen or filters something. */
export function Chip({
  ref,
  label,
  accessibilityLabel = label,
  on = false,
  disabled,
  role = "radio",
  tick,
  menu,
  onPress,
}: {
  ref?: Ref<ViewInstance>;
  label: string;
  accessibilityLabel?: string;
  on?: boolean;
  disabled?: boolean;
  role?: "radio" | "button";
  /** Marks the chosen one with a check too, where its colour is all that would say so. */
  tick?: boolean;
  /** It opens a menu, which its arrow says. */
  menu?: boolean;
  onPress: () => void;
}) {
  const m = useMaterial();
  const ink = disabled ? withAlpha(m.onSurface, 0.38) : on ? m.onSecondaryContainer : m.onSurfaceVariant;
  const edge = on ? m.secondaryContainer : disabled ? withAlpha(m.onSurface, 0.12) : m.outlineVariant;
  return (
    <Morph
      ref={ref}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={role === "radio" ? { checked: on, disabled } : { disabled }}
      disabled={disabled}
      hitSlop={{ top: 8, bottom: 8 }}
      rest={evenly(on ? CHIP / 2 : 8)}
      pressed={evenly(on ? 8 : 4)}
      fill={on ? m.secondaryContainer : "transparent"}
      ink={ink}
      onPress={onPress}
      style={[styles.chip, { borderColor: edge }, tick && on && styles.ticked, menu && styles.opens]}
    >
      {tick && on ? <CheckIcon color={ink} size={18} /> : null}
      <Text numberOfLines={1} style={[materialType.labelLarge, { color: ink }]}>
        {label}
      </Text>
      {menu ? <DropDownIcon filled color={ink} size={18} /> : null}
    </Morph>
  );
}

/** A chip that opens a menu, and names its value once it filters something. */
export function FilterChip({ onPress, ...chip }: { label: string; accessibilityLabel: string; on?: boolean; disabled?: boolean; onPress: () => void }) {
  const node = useRef<ViewInstance>(null);
  return (
    <Chip
      ref={node}
      role="button"
      menu
      {...chip}
      onPress={() => {
        rememberAnchor(node.current);
        onPress();
      }}
    />
  );
}

export type IconTone = "plain" | "tonal" | "filled";

/** Set inside the top app bar, whose icon buttons lie on a disc of their own. */
export const InTopBar = createContext(false);

/** A 48 dp target with a 40 dp disc in it, which gets corners under the finger. `plain` shows the disc only then. */
export function IconButton({
  ref,
  label,
  icon,
  onPress,
  disabled,
  color,
  tone = "plain",
  style,
}: {
  ref?: Ref<ViewInstance>;
  label: string | undefined;
  icon: (color: string) => ReactNode;
  onPress: () => void;
  disabled?: boolean;
  /** The icon's color; the standard is on-surface-variant. */
  color?: string;
  tone?: IconTone;
  style?: StyleProp<ViewStyle>;
}) {
  const m = useMaterial();
  const finger = usePress();
  const { press } = finger;
  const face = {
    plain: { fill: "transparent", ink: m.onSurfaceVariant },
    tonal: { fill: m.surfaceContainerHighest, ink: m.onSurfaceVariant },
    filled: { fill: m.primary, ink: m.onPrimary },
  }[tone];
  const ink = disabled ? withAlpha(m.onSurface, 0.38) : (color ?? face.ink);
  const shape = useAnimatedStyle(() => ({ borderRadius: Math.max(0, DISC / 2 + (8 - DISC / 2) * press.value) }));
  const layer = useAnimatedStyle(() => ({ opacity: PRESSED * Math.min(1, press.value) }));
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPressIn={finger.onPressIn}
      onPressOut={finger.onPressOut}
      onPress={onPress}
      style={[styles.iconButton, style]}
    >
      {/* Not round the icon: a count on it reaches past the disc. */}
      <Animated.View pointerEvents="none" style={[styles.disc, { backgroundColor: disabled && tone !== "plain" ? withAlpha(m.onSurface, 0.1) : face.fill }, shape]} />
      <Animated.View pointerEvents="none" style={[styles.disc, { backgroundColor: ink }, shape, layer]} />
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
    <Morph
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      rest={evenly(BUTTON.small.height / 2)}
      pressed={evenly(BUTTON.small.pressed)}
      ink={ink}
      onPress={onPress}
      style={styles.textButton}
    >
      <Text style={[materialType.labelLarge, { color: ink }]}>{label}</Text>
    </Morph>
  );
}

export interface NavItem {
  key: string;
  label: string;
  icon: (color: string) => ReactNode;
  current: boolean;
  dim?: boolean;
  onPress: () => void;
}

/** A place that opens but has little to offer now. Its word can still be read. */
const DIM = 0.75;

/**
 * The navigation bar: 64 dp on the surface container, each destination an icon over its label, the current one with
 * a pill-shaped indicator that springs out from its middle.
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
  const width = useSprung(item.current ? 1 : 0, SPRINGS.standard);
  const shown = useSprung(item.current ? 1 : 0, SPRINGS.effects);
  const finger = usePress();
  const { press } = finger;
  const indicator = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scaleX: 0.4 + 0.6 * width.value }] }));
  const layer = useAnimatedStyle(() => ({ opacity: PRESSED * Math.min(1, press.value) }));
  // The icon gives a little under the finger, and comes back past its size.
  const icon = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.12 * press.value }] }));
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={item.label}
      accessibilityState={{ selected: item.current }}
      onPressIn={finger.onPressIn}
      onPressOut={finger.onPressOut}
      onPress={item.onPress}
      style={styles.destination}
    >
      <View style={styles.indicatorSlot}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.indicator, { backgroundColor: m.secondaryContainer }, indicator]} />
        <Animated.View style={[StyleSheet.absoluteFill, styles.indicator, { backgroundColor: m.onSurface }, layer]} />
        <Animated.View style={icon}>{item.icon(item.current ? m.onSecondaryContainer : item.dim ? withAlpha(m.onSurfaceVariant, DIM) : m.onSurfaceVariant)}</Animated.View>
      </View>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={[item.current ? materialType.labelMediumEmphasized : materialType.labelMedium, { color: item.current ? m.secondary : item.dim ? withAlpha(m.onSurfaceVariant, DIM) : m.onSurfaceVariant }]}>
        {item.label}
      </Text>
    </Pressable>
  );
}

const CHIP = 32;
const DISC = 40;
/** 40 dp is less than a finger is given elsewhere. */
const GROUP_SLOP = { top: 4, bottom: 4 };

const styles = StyleSheet.create({
  off: { opacity: 0.38 },
  clip: { overflow: "hidden" },
  track: { width: TRACK.width, height: TRACK.height, borderRadius: TRACK.height / 2, borderWidth: BORDER },
  // The handle's middle is 16 dp in from the track's end it rests at.
  handlePlace: { position: "absolute", left: -BORDER, top: -BORDER, width: TRACK.height, height: TRACK.height, alignItems: "center", justifyContent: "center" },
  handle: { position: "absolute", left: (TRACK.height - HANDLE.pressed) / 2, top: (TRACK.height - HANDLE.pressed) / 2, width: HANDLE.pressed, height: HANDLE.pressed, borderRadius: HANDLE.pressed / 2 },
  connected: { flexDirection: "row", gap: PIECE_GAP },
  stretch: { alignSelf: "stretch" },
  piece: { minHeight: BUTTON.small.height, flexDirection: "row", alignItems: "center", justifyContent: "center", minWidth: TOUCH, paddingHorizontal: 16 },
  densePiece: { minWidth: TOUCH, paddingHorizontal: 10 },
  share: { flex: 1, paddingHorizontal: 8 },
  checkArea: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  box: { width: 18, height: 18, borderRadius: 2, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  chip: { minHeight: CHIP, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, borderWidth: 1 },
  ticked: { paddingLeft: 8 },
  opens: { paddingRight: 8 },
  iconButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  disc: { position: "absolute", left: (48 - DISC) / 2, top: (48 - DISC) / 2, width: DISC, height: DISC },
  textButton: { minHeight: BUTTON.small.height, minWidth: 48, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  nav: { flexDirection: "row", minHeight: bars.materialTabs },
  destination: { flex: 1, minHeight: bars.materialTabs, alignItems: "center", justifyContent: "center", gap: 4 },
  indicatorSlot: { width: 56, height: 32, alignItems: "center", justifyContent: "center" },
  indicator: { borderRadius: 16 },
});
