import { rubberBand } from "@grabberx/shared/lib/motion-core";
import { Children, createContext, Fragment, isValidElement, use, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, useColorScheme, useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { Easing, ReduceMotion, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { titleCase, placeMenu } from "../core/look";
import { withAlpha } from "../core/material-color";
import type { MaterialScheme } from "../core/material-color";
import type { Rect } from "../core/look";
import { isSameAnchor, lastAnchor } from "./anchor";
import { PrimaryButton, SecondaryButton, useCapsuleFill } from "./controls";
import { FaceSheen, Glass, MorphGlass, useHybrid } from "./glass";
import { CheckIcon } from "./icons";
import type { IconProps } from "./icons";
import { DRAG_SLOP, menuFinger, tick } from "./menu-finger";
import { useGlassSettings, useLook, useMaterialSchemes } from "./look";
import { MaterialTextButton, ripple } from "./material";
import { BASE, EASE_OUT, FAST, glassSpring, M3, SPRING } from "./motion";
import { Portal, useBackLayer } from "./portal";
import { Text, TextInput } from "./text";
import { materialType, OnStage, radius, space, STAGE, TOUCH, type, useColors, useMaterial, useShape } from "./theme";
import type { Colors } from "./theme";

const DISMISS_DISTANCE = 90;
const DISMISS_VELOCITY = 500;
const SHEET_RADIUS = 38;
const FLOAT_GAP = 8;
const STAGE_LINE = "rgba(252,252,252,0.2)";
/** Material's scrim: black at 32%. */
const MATERIAL_SCRIM = "rgba(0,0,0,0.32)";

/** Material's colours for an overlay, dark over a photo or video whatever the phone's theme. */
function useOverlayScheme(onStage = false): MaterialScheme {
  const schemes = useMaterialSchemes();
  const scheme = useColorScheme();
  return onStage || scheme === "dark" ? schemes.dark : schemes.light;
}

/** Keeps an overlay mounted, still showing what it did, until it has slid or faded away and calls `gone`. */
function usePresence(open: boolean, children: ReactNode) {
  const [present, setPresent] = useState(open);
  const wanted = useRef(open);
  wanted.current = open;
  useLayoutEffect(() => {
    if (open) setPresent(true);
  }, [open]);
  // The screen may have let go of the content already.
  const shown = useRef(children);
  if (open) shown.current = children;
  return { present, shown: shown.current, gone: () => setPresent(wanted.current) };
}

/**
 * Counts the controls a menu has grown out of. One that is opened from another control while it still goes back to the
 * first is a new menu: kept, it would go on hanging from the first with the rows of the second.
 */
function useOpening(open: boolean): number {
  const [opening, setOpening] = useState({ open, anchor: lastAnchor(), count: 0 });
  if (open !== opening.open) {
    const anchor = open ? lastAnchor() : opening.anchor;
    setOpening({ open, anchor, count: opening.count + (isSameAnchor(anchor, opening.anchor) ? 0 : 1) });
  }
  return opening.count;
}

interface SheetProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** The viewer's details lie over the photo without dimming it. */
  scrim?: boolean;
  /** Reports the panel's height, so what is behind can make room. */
  onHeight?: (height: number) => void;
  /** Rises from the bottom of the view it is in, which stops above the screen's own edge, rather than over everything. */
  inline?: boolean;
  /** A solid dark panel in both looks, as the PC's viewer shows its details. */
  onStage?: boolean;
  /** Something in it is under way: a tap beside it, Back and a drag leave it where it is. */
  held?: boolean;
}

/**
 * A panel that rises from the bottom edge on a spring and slides back down to close: when `open` turns false, on a
 * tap outside, on Back, or when dragged down by its handle.
 */
export function Sheet({ open, children, ...props }: SheetProps) {
  const { present, shown, gone } = usePresence(open, children);
  if (!present) return null;
  const panel = (
    <Panel {...props} open={open} onGone={gone}>
      {shown}
    </Panel>
  );
  return props.inline ? panel : <Portal>{panel}</Portal>;
}

function Panel({ open, onClose: close, onGone, scrim = true, onHeight, inline, onStage, held = false, children }: SheetProps & { onGone: () => void }) {
  const colors = useColors();
  const safe = useSafeAreaInsets();
  const insets = inline ? { ...safe, bottom: 0 } : safe;
  const { glass, material } = useLook();
  const m = useOverlayScheme(onStage);
  // Material's sheets rise on its emphasized curve instead of a spring.
  const rise = () => (material ? withTiming(0, M3.enter) : withSpring(0, SPRING.sheet));
  const onClose = () => {
    if (!held) close();
  };
  const screen = useWindowDimensions().height;
  const size = useSharedValue(screen);
  const offset = useSharedValue(screen);
  const dim = useSharedValue(0);
  const risen = useRef(false);

  useBackLayer(open, onClose);

  useEffect(() => {
    if (open) {
      if (!risen.current) return;
      offset.value = rise();
      dim.value = withTiming(1, BASE);
      return;
    }
    onHeight?.(0);
    dim.value = withTiming(0, FAST);
    offset.value = withTiming(size.value + FLOAT_GAP + insets.bottom, { duration: 220, easing: EASE_OUT }, (done) => {
      "worklet";
      if (done) scheduleOnRN(onGone);
    });
  }, [open]);

  const drag = usePanGesture({
    minDistance: 4,
    onUpdate: (event) => {
      const dy = event.translationY;
      offset.value = dy > 0 ? dy : -rubberBand(-dy, 120);
      dim.value = Math.min(1, Math.max(0, 1 - dy / size.value));
    },
    onDeactivate: (event) => {
      if (!held && !event.canceled && (event.translationY > DISMISS_DISTANCE || (event.translationY > 20 && event.velocityY > DISMISS_VELOCITY))) {
        scheduleOnRN(onClose);
      } else {
        offset.value = withSpring(0, SPRING.release);
        dim.value = withTiming(1, FAST);
      }
    },
  });

  const slide = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  const shade = useAnimatedStyle(() => ({ opacity: dim.value }));

  const content = (
    <>
      <GestureDetector gesture={drag}>
        <View collapsable={false} style={material ? sheetStyles.materialHandle : sheetStyles.handle}>
          {material ? (
            <View style={[sheetStyles.materialGrabber, { backgroundColor: withAlpha(m.onSurfaceVariant, 0.4) }]} />
          ) : (
            <View style={[sheetStyles.grabber, { backgroundColor: onStage ? STAGE_LINE : colors.fill }]} />
          )}
        </View>
      </GestureDetector>
      <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={sheetStyles.scroll} contentContainerStyle={{ paddingBottom: glass && !onStage ? space.medium : Math.max(space.screen, insets.bottom) }}>
        {children}
      </ScrollView>
    </>
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? "box-none" : "none"}>
      {scrim ? (
        <Animated.View style={[StyleSheet.absoluteFill, sheetStyles.dim, material && sheetStyles.materialDim, shade]}>
          <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
      ) : null}
      <KeyboardAvoidingView behavior="padding" style={[StyleSheet.absoluteFill, sheetStyles.bottom]} pointerEvents="box-none">
        <Animated.View
          style={[sheetStyles.width, { maxHeight: screen * 0.75 }, slide]}
          onLayout={(event) => {
            const height = event.nativeEvent.layout.height;
            size.value = height;
            onHeight?.(height);
            if (risen.current) return;
            risen.current = true;
            offset.value = height;
            offset.value = rise();
            dim.value = withTiming(1, BASE);
          }}
        >
          {material ? (
            // Material's bottom sheet: the low container colour, 28 dp corners on top, no line and no float.
            <View style={[sheetStyles.material, { backgroundColor: m.surfaceContainerLow }]}>
              <OnStage value={Boolean(onStage)}>{content}</OnStage>
            </View>
          ) : onStage ? (
            <View style={[sheetStyles.panel, sheetStyles.stage]}>
              <OnStage value>{content}</OnStage>
            </View>
          ) : glass ? (
            <PaneBody ground={colors.paper} style={[sheetStyles.floating, { marginBottom: FLOAT_GAP + insets.bottom }]}>
              {content}
            </PaneBody>
          ) : (
            <View style={[sheetStyles.panel, { backgroundColor: colors.paper, borderColor: colors.line }]}>{content}</View>
          )}
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  );
}

/**
 * What a sheet or dialog of Liquid Glass lies on. Solid, as the page showed through the words, and nothing is clipped to the corners:
 * Android clips without smoothing their edges. With Hybrid it is the PC's pane (`PaneDialog`): the kit's corners, light and
 * shadow round the solid ground. Its buttons are flat, as in all glass. `sheen` lays the light of a tilted phone on it.
 */
function PaneBody({ ground, sheen, style, children }: { ground: string; sheen?: boolean; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const colors = useColors();
  const { shadow } = useGlassSettings();
  const light = sheen ? <FaceSheen radius={SHEET_RADIUS} style={sheetStyles.solid} /> : null;
  if (!useHybrid()) {
    return (
      <View style={[sheetStyles.painted, style, { backgroundColor: ground, outlineColor: colors.line }]}>
        {light}
        {children}
      </View>
    );
  }
  // The kit's pane casts the shadow of Liquid glass in both themes, lighter than a menu's, and one of its own under that.
  const boxShadow = `0 24px 36px rgba(0,0,0,${(0.117 * shadow) / 100}), 0 28px 70px rgba(0,0,0,0.16)`;
  return (
    <Glass panel shadow={false} radius={SHEET_RADIUS} ground={colors.surface} style={[{ boxShadow }, style]}>
      <View style={[sheetStyles.solid, { backgroundColor: colors.surface }]} pointerEvents="none" />
      {light}
      {children}
    </Glass>
  );
}

export function SheetHeading({ children, exact }: { children: string; exact?: boolean }) {
  const colors = useColors();
  const { glass } = useLook();
  const menu = use(InMenu);
  if (use(InMaterialMenu)) {
    return (
      <Text style={[materialType.titleSmall, sheetStyles.materialHeading, { color: colors.ink2 }]} numberOfLines={1}>
        {children}
      </Text>
    );
  }
  return (
    <Text style={[type.small, menu ? sheetStyles.menuHeading : glass ? sheetStyles.glassHeading : sheetStyles.heading, { color: colors.ink2 }]} numberOfLines={1}>
      {/* A name is shown as it is written. */}
      {glass && !exact ? titleCase(children) : children}
    </Text>
  );
}

/** Rows under each heading, drawn as one rounded group the way the PC's phone menu draws them. */
export function SheetGroups({ children }: { children: ReactNode }) {
  const colors = useColors();
  const { glass } = useLook();
  if (glass) return <>{children}</>;
  return (
    <View style={sheetStyles.groups}>
      {groupRows(children).map((group, index) => (
        <View key={group.heading?.key ?? index}>
          {group.heading}
          <View style={[sheetStyles.group, { backgroundColor: colors.sunken }]}>
            {group.rows.map((row, at) => (
              <View key={row.key ?? at} style={at > 0 && [sheetStyles.divider, { borderTopColor: colors.line }]}>
                {row}
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

/** A menu's rows under each heading, with nothing in the groups that have no rows. */
function groupRows(children: ReactNode) {
  const groups: { heading: ReactElement | null; rows: ReactElement[] }[] = [];
  const read = (nodes: ReactNode) => {
    Children.forEach(nodes, (node) => {
      if (!isValidElement(node)) return;
      if (node.type === Fragment) {
        read((node.props as { children?: ReactNode }).children);
        return;
      }
      if (node.type === SheetHeading) {
        groups.push({ heading: node, rows: [] });
        return;
      }
      if (groups.length === 0) groups.push({ heading: null, rows: [] });
      groups.at(-1)!.rows.push(node);
    });
  };
  read(children);
  return groups.filter((group) => group.rows.length > 0);
}

/** One line of a sheet. With `checked` it is one choice of a group. `hint` says why it is off. */
export function SheetRow({
  label,
  onPress,
  checked,
  danger,
  disabled,
  hint,
  icon: Icon,
}: {
  label: string;
  onPress: () => void;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  hint?: string | null;
  /** Shown in Liquid Glass and Material menus. */
  icon?: ComponentType<IconProps>;
}) {
  const colors = useColors();
  const { glass, material } = useLook();
  const materialMenu = use(InMaterialMenu);
  const shape = useShape();
  const choose = use(ChoiceLight);
  const menu = use(InMenu);
  const color = disabled ? colors.ink3 : danger ? colors.danger : colors.ink;
  const pressedFill = menu ? menuFill(colors) : colors.fill;

  const id = useId();
  const press = useRef(onPress);
  press.current = onPress;
  const spot = useRef<{ y: number; height: number } | null>(null);
  const place = () => {
    if (spot.current) menu?.place(id, { ...spot.current, off: Boolean(disabled), run: () => press.current() });
  };
  useLayoutEffect(place, [disabled]);
  useEffect(() => () => menu?.remove(id), []);
  if (material) {
    // Material's menu item, 48 dp, or a 56 dp list item in a sheet: an icon in the variant colour, a ripple, and a
    // check at the end for the chosen one.
    return (
      <Pressable
        accessibilityRole={checked === undefined ? "button" : "radio"}
        accessibilityState={checked === undefined ? { disabled } : { checked, disabled }}
        disabled={disabled}
        android_ripple={ripple(colors.ink)}
        onPress={onPress}
        style={[sheetStyles.row, materialMenu ? sheetStyles.materialMenuRow : sheetStyles.materialRow]}
      >
        {Icon ? <Icon color={disabled ? colors.ink3 : danger ? colors.danger : colors.ink2} size={materialMenu ? 20 : 24} /> : null}
        <View style={sheetStyles.fill}>
          <Text style={[materialMenu ? materialType.labelLarge : materialType.bodyLarge, { color }]}>{label}</Text>
          {hint ? <Text style={[materialType.bodySmall, { color: colors.ink2 }]}>{hint}</Text> : null}
        </View>
        {checked ? <CheckIcon color={colors.accent} size={materialMenu ? 18 : 20} /> : null}
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : "radio"}
      accessibilityState={checked === undefined ? { disabled } : { checked, disabled }}
      disabled={disabled}
      onPressIn={choose ? (event) => choose(event.nativeEvent.pageX, event.nativeEvent.pageY) : undefined}
      onPress={onPress}
      onLayout={
        menu
          ? (event) => {
              spot.current = { y: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height };
              place();
            }
          : undefined
      }
      style={({ pressed }) => [sheetStyles.row, menu ? sheetStyles.menuRow : glass && [sheetStyles.glassRow, { borderRadius: shape.input }], pressed && { backgroundColor: pressedFill }]}
    >
      {glass && Icon ? (
        <View style={menu ? sheetStyles.menuIcon : sheetStyles.icon}>
          <Icon color={color} size={menu ? 16 : 20} />
        </View>
      ) : null}
      <View style={sheetStyles.fill}>
        <Text style={[menu ? sheetStyles.menuLabel : type.body, { color }]}>{label}</Text>
        {hint ? <Text style={[type.small, { color: colors.ink2 }]}>{hint}</Text> : null}
      </View>
      {!checked ? null : menu ? (
        <View style={sheetStyles.menuCheck}>
          <CheckIcon color={color} size={16} strokeWidth={2.4} />
        </View>
      ) : (
        <CheckIcon color={colors.accent} size={18} />
      )}
    </Pressable>
  );
}

/** A sheet with one text field, e.g. a folder's new name. Saving an unchanged or empty value is off. */
interface PromptOptions {
  /** Several lines, in a fixed-width face, for something written like code. */
  multiline?: boolean;
  /** Saving it empty is allowed, to clear it. */
  allowEmpty?: boolean;
  placeholder?: string;
  /** Why the text can't be saved as it is, or null when it can. */
  validate?: (value: string) => string | null;
}

/** A menu's rows close it, then do their thing: `const choose = afterClosing(close)`, then `choose(run)`. */
export const afterClosing = (close: () => void) => (run: () => void) => () => {
  close();
  run();
};

export function PromptSheet({
  open,
  onClose,
  title,
  label,
  initial,
  action,
  hint,
  onSubmit,
  ...options
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  label: string;
  initial: string;
  action: string;
  hint?: string;
  onSubmit: (value: string) => void;
} & PromptOptions) {
  const { material } = useLook();
  const prompt = <Prompt {...{ onClose, title, label, initial, action, hint, onSubmit }} {...options} />;
  // Material asks for a name in a dialog, as Android's own apps do.
  if (material) {
    return (
      <Dialog open={open} onClose={onClose}>
        {prompt}
      </Dialog>
    );
  }
  return (
    <Sheet open={open} onClose={onClose}>
      {prompt}
    </Sheet>
  );
}

// Keeps its own text, so typing redraws only the sheet.
function Prompt({
  onClose,
  title,
  label,
  initial,
  action,
  hint,
  onSubmit,
  multiline,
  allowEmpty,
  placeholder,
  validate,
}: {
  onClose: () => void;
  title: string;
  label: string;
  initial: string;
  action: string;
  hint?: string;
  onSubmit: (value: string) => void;
} & PromptOptions) {
  const colors = useColors();
  const shape = useShape();
  const { glass, material } = useLook();
  const m = useMaterial();
  const painted = useCapsuleFill();
  const [focused, setFocused] = useState(false);
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  const problem = validate && trimmed !== "" ? validate(trimmed) : null;
  const ready = (allowEmpty || trimmed !== "") && trimmed !== initial.trim() && problem === null;
  const submit = () => {
    if (!ready) return;
    onSubmit(trimmed);
    onClose();
  };
  if (material) {
    // A dialog with Material's outlined text field: the label sits in a gap of the outline, which thickens and takes
    // the primary colour while typing, or the error colour when the text can't be saved.
    const edge = problem ? m.error : focused ? m.primary : m.outline;
    return (
      <>
        <Text accessibilityRole="header" style={[materialType.headlineSmall, { color: m.onSurface }]}>
          {title}
        </Text>
        <View style={sheetStyles.field}>
          <View style={[sheetStyles.outlined, { borderColor: edge, borderWidth: focused || problem ? 2 : 1 }]}>
            <TextInput
              accessibilityLabel={label}
              defaultValue={initial}
              onChangeText={setValue}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={placeholder}
              placeholderTextColor={m.onSurfaceVariant}
              cursorColor={m.primary}
              selectionColor={withAlpha(m.primary, 0.4)}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              multiline={multiline}
              onSubmitEditing={multiline ? undefined : submit}
              style={[materialType.bodyLarge, sheetStyles.materialInput, multiline && sheetStyles.code, { color: m.onSurface }]}
            />
            <Text style={[materialType.bodySmall, sheetStyles.notch, { color: problem ? m.error : focused ? m.primary : m.onSurfaceVariant, backgroundColor: m.surfaceContainerHigh }]}>
              {label}
            </Text>
          </View>
          {problem ? (
            <Text accessibilityLiveRegion="polite" style={[materialType.bodySmall, sheetStyles.support, { color: m.error }]}>
              {problem}
            </Text>
          ) : hint ? (
            <Text style={[materialType.bodySmall, sheetStyles.support, { color: m.onSurfaceVariant }]}>{hint}</Text>
          ) : null}
        </View>
        <View style={dialogStyles.actions}>
          <MaterialTextButton label="Cancel" onPress={onClose} />
          <MaterialTextButton label={action} onPress={submit} disabled={!ready} />
        </View>
      </>
    );
  }
  return (
    <View style={sheetStyles.prompt}>
      <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
        {title}
      </Text>
      <View style={sheetStyles.field}>
        <Text style={[type.small, { color: colors.ink2 }]}>{label}</Text>
        <TextInput
          accessibilityLabel={label}
          defaultValue={initial}
          onChangeText={setValue}
          placeholder={placeholder}
          placeholderTextColor={colors.ink3}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          multiline={multiline}
          onSubmitEditing={multiline ? undefined : submit}
          style={[
            type.body,
            sheetStyles.input,
            multiline && sheetStyles.code,
            { backgroundColor: colors.sunken, color: colors.ink, borderRadius: shape.button },
            glass && painted,
          ]}
        />
        {problem ? (
          <Text accessibilityLiveRegion="polite" style={[type.small, { color: colors.danger }]}>
            {problem}
          </Text>
        ) : hint ? (
          <Text style={[type.small, { color: colors.ink2 }]}>{hint}</Text>
        ) : null}
      </View>
      <View style={sheetStyles.buttons}>
        <SecondaryButton plain label="Cancel" onPress={onClose} style={sheetStyles.fill} />
        <PrimaryButton label={action} onPress={submit} disabled={!ready} style={sheetStyles.fill} />
      </View>
    </View>
  );
}

const sheetStyles = StyleSheet.create({
  fill: { flex: 1 },
  bottom: { justifyContent: "flex-end" },
  // On its side a phone is too wide for a sheet, and the camera's cutout would lie on its rows.
  width: { width: "100%", maxWidth: 640, alignSelf: "center" },
  dim: { backgroundColor: "rgba(14,14,14,0.4)" },
  panel: {
    flexShrink: 1,
    borderTopLeftRadius: radius.large,
    borderTopRightRadius: radius.large,
    borderTopWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 -10px 30px rgba(0,0,0,0.14)",
  },
  stage: { backgroundColor: STAGE, borderColor: STAGE_LINE },
  floating: { flexShrink: 1, marginHorizontal: FLOAT_GAP },
  // The line is what parts it from a dark page, where the shadow can't be seen.
  painted: { borderRadius: SHEET_RADIUS, boxShadow: "0 10px 30px rgba(0,0,0,0.18)", outlineWidth: 1, outlineStyle: "solid" },
  // One line in from the edge, as on the PC.
  solid: { position: "absolute", top: 1, right: 1, bottom: 1, left: 1, borderRadius: SHEET_RADIUS },
  handle: { paddingVertical: 10, alignItems: "center" },
  grabber: { width: 36, height: 5, borderRadius: 3 },
  scroll: { flexGrow: 0 },
  groups: { paddingHorizontal: space.screen, gap: space.screen },
  group: { borderRadius: radius.large, overflow: "hidden" },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  heading: { paddingHorizontal: 14, paddingBottom: 6 },
  glassHeading: { paddingHorizontal: space.section, paddingTop: 14, paddingBottom: space.tight, fontWeight: "600" },
  row: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: space.medium, paddingHorizontal: 14, paddingVertical: 8 },
  glassRow: { marginHorizontal: space.small, paddingHorizontal: space.medium },
  icon: { width: 24, alignItems: "center" },
  // GlassMenu's rows and words (glass-menu.tsx), 44 dp tall for a finger where the PC's are 40.
  menuHeading: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4, fontSize: 12, lineHeight: 16, fontWeight: "500" },
  menuRow: { minHeight: TOUCH, gap: 10, marginHorizontal: 6, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16 },
  menuIcon: { width: 16, alignItems: "center" },
  menuLabel: { fontSize: 15, lineHeight: 20, fontWeight: "500" },
  menuCheck: { marginLeft: 6 },
  menuSeparator: { height: 1, marginHorizontal: 20, marginVertical: 4 },
  hover: { position: "absolute", left: 6, right: 6, borderRadius: 16 },
  prompt: { paddingHorizontal: space.screen, paddingTop: space.tight, gap: space.screen },
  field: { gap: 6 },
  input: { minHeight: 48, paddingHorizontal: 14 },
  // A few lines high and no more, so the buttons under it stay above the keyboard.
  code: { minHeight: 112, maxHeight: 180, paddingVertical: 12, textAlignVertical: "top", fontFamily: "monospace", fontSize: 14, lineHeight: 20 },
  buttons: { flexDirection: "row", gap: space.small },
  materialDim: { backgroundColor: MATERIAL_SCRIM },
  material: { flexShrink: 1, borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  materialHandle: { paddingTop: 16, paddingBottom: 12, alignItems: "center" },
  materialGrabber: { width: 32, height: 4, borderRadius: 2 },
  materialHeading: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  materialRow: { minHeight: 56, gap: 16, paddingHorizontal: 16 },
  materialMenuRow: { minHeight: 48, gap: 12, paddingHorizontal: 12 },
  outlined: { borderRadius: 4, marginTop: 6 },
  materialInput: { minHeight: 52, paddingHorizontal: 15 },
  notch: { position: "absolute", left: 11, top: -9, paddingHorizontal: 4 },
  support: { paddingHorizontal: 16 },
});

// Holds the longest label there is ("Resume automatic updates") on one line, beside its icon.
const WIDTH = 268;
const POPOVER_RADIUS = 24;

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Over a photo or video: dark glass in both themes, as the PC's viewer draws its menus. */
  onStage?: boolean;
}

/** A glass panel the control that opened it turns into, and back. */
export function Popover({ open, children, onClose, onStage }: PopoverProps) {
  const { present, shown, gone } = usePresence(open, children);
  const opening = useOpening(open);
  if (!present) return null;
  return (
    <Portal>
      <Bubble key={opening} open={open} onClose={onClose} onStage={onStage} onGone={gone}>
        {shown}
      </Bubble>
    </Portal>
  );
}

/**
 * MENU in src/components/liquid-glass/engine.ts, as its `grow` opening plays it (glass-popup.tsx): one shape, from the
 * control's outline to the menu's. Opening, the edge that leads down (or up) and the height each have a spring, and so
 * do the two across, all slower than the first pair: the body is thrown past the menu and comes back. Closing, one
 * spring takes all of it back. What lay on the control stays in its place and goes as the glass leaves it (labelFrom to
 * labelTo). The content lies where it will rest and shows as the glass opens over it, out of a blur and settling from a
 * little larger; closing, it goes ahead of the glass. Nearly back on the control, the menu's frosted glass gives way
 * to the control's clear glass in the same shape, which lands on the control and hands over to it.
 */
const MENU = {
  open: 0.94,
  openBounce: 0.18,
  close: 0.56,
  closeBounce: 0.1,
  reach: 0.43,
  reachBounce: 0.47,
  size: 0.33,
  sizeBounce: 0,
  reachAcross: 0.54,
  reachAcrossBounce: 0.28,
  sizeAcross: 0.58,
  sizeAcrossBounce: 0.2,
  round: 0.5,
  roundFrom: 0.55,
  roundUntil: 0.85,
  labelFrom: 0.01,
  labelTo: 0.12,
  labelBlur: 3,
  contentFrom: 0.3,
  contentTo: 0.7,
  contentBlur: 8,
  contentZoom: 0.22,
  contentZoomFrom: 0.45,
  // Closing, the list is still leaving while the control's label arrives, so one turns into the other.
  leaveFrom: 0.2,
  leaveTo: 0.85,
  leaveShrink: 0.14,
  returnFrom: 0.02,
  returnTo: 0.5,
  /**
   * Closing, the frosted glass thaws from this near the control. The PC starts at 0.3, but its clear glass shows far
   * more than the phone's: from there the menu seemed to vanish while still twice the size of the button.
   */
  thaw: 0.2,
  /** Hybrid is one glass all the way, as on the PC: the control's gives way to the menu's between the control and this, and back. */
  frostTo: 0.3,
  /** Closing, this near the control the control is drawn again, under glass which then fades off it. */
  landed: 0.012,
};

const menuSpring = (period: number, bounce: number) => glassSpring((2 * Math.PI) / period, 1 - bounce);
const OPEN = menuSpring(MENU.open, MENU.openBounce);
const CLOSE = menuSpring(MENU.close, MENU.closeBounce);
const REACH = menuSpring(MENU.reach, MENU.reachBounce);
const SIZE = menuSpring(MENU.size, MENU.sizeBounce);
const REACH_ACROSS = menuSpring(MENU.reachAcross, MENU.reachAcrossBounce);
const SIZE_ACROSS = menuSpring(MENU.sizeAcross, MENU.sizeAcrossBounce);
const HAND_OVER = { duration: 160, easing: Easing.inOut(Easing.quad) };

function smooth(from: number, to: number, value: number): number {
  "worklet";
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/**
 * One axis of the shape: its middle and half its size. The edge on the menu's side goes by `edge` and the size by
 * `size`, so the edge by the control is whatever the two leave it. Where the middles line up, both edges go by `edge`.
 */
function axis(from: number, fromHalf: number, to: number, toHalf: number, edge: number, size: number) {
  "worklet";
  const grown = toHalf - fromHalf;
  const sided = Math.min(1, Math.abs(to - from) / Math.max(Math.abs(grown), 1));
  const by = edge + (size - edge) * sided;
  return { half: Math.max(fromHalf + grown * by, 0.5), mid: from + (to - from) * edge + sided * Math.sign(to - from) * grown * (edge - by) };
}

/** The shape on its way from the control to the menu, which lies above or below it. `p` is how far the corners are. */
function pour(p: number, reach: number, size: number, reachAcross: number, sizeAcross: number, control: Rect, menu: Rect) {
  "worklet";
  const mix = (from: number, to: number, t: number) => from + (to - from) * t;
  const across = axis(control.x + control.width / 2, control.width / 2, menu.x + menu.width / 2, menu.width / 2, reachAcross, sizeAcross);
  const along = axis(control.y + control.height / 2, control.height / 2, menu.y + menu.height / 2, menu.height / 2, reach, size);
  const half = Math.min(across.half, along.half);
  const far = Math.min(1, Math.max(0, p));
  const own = mix(Math.min(control.width, control.height) / 2, Math.min(POPOVER_RADIUS, half), far);
  const round = Math.min(half, Math.max(own, 2 * MENU.round * half));
  const corner = Math.min(half, mix(own, round, 1 - smooth(MENU.roundFrom, MENU.roundUntil, far)));
  return { left: across.mid - across.half, top: along.mid - along.half, width: Math.max(1, 2 * across.half), height: Math.max(1, 2 * along.half), corner };
}

/** A row of a menu says where it was pressed, for the light around a choice. */
const ChoiceLight = createContext<((x: number, y: number) => void) | null>(null);

interface MenuRow {
  y: number;
  height: number;
  off: boolean;
  run: () => void;
}

/** Set inside a Material menu, whose rows are its menu items. */
const InMaterialMenu = createContext(false);

/** Set inside a menu: rows are compact, and say where they lie so that a dragged finger can choose one. */
const InMenu = createContext<{ place: (id: string, row: MenuRow) => void; remove: (id: string) => void } | null>(null);

/** A dragged finger takes the menu a little way after it; let go, the menu wobbles back (PULL in engine.ts). */
const PULL_REACH = 12;
const PULL_GIVE = 0.35;
const PULL_FOLLOW = menuSpring(0.2, 0);
const PULL_WOBBLE = menuSpring(0.5, 0.42);

// The glass under a closing menu lights for no choice of its own.
const NO_CHOICE = { count: 0, x: 0, y: 0 };

/** The row under the finger in a glass menu: `bg-current/10` on the PC. */
const menuFill = (colors: Colors) => withAlpha(colors.ink, 0.1);

function Hover({ style }: { style: object }) {
  const colors = useColors();
  return <Animated.View style={[sheetStyles.hover, { backgroundColor: menuFill(colors) }, style]} pointerEvents="none" />;
}

function Bubble({ open, onClose, onGone, onStage = false, children }: PopoverProps & { onGone: () => void }) {
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { still } = useLook();
  const [anchor] = useState(lastAnchor);
  // Where the glass goes back to: the control as it is by then, which a new value may have made wider.
  const [home, setHome] = useState(anchor);
  const poured = useSharedValue(0);
  const reach = useSharedValue(0);
  const size = useSharedValue(0);
  const reachAcross = useSharedValue(0);
  const sizeAcross = useSharedValue(0);
  // How much of the menu's glass is left once it lies on the control again.
  const left = useSharedValue(1);
  // Which way it is going, for the worklets: they must not see the new way before the springs have it.
  const closing = useSharedValue(false);
  const tall = useSharedValue(0);
  // Its height as it opened, which decides the side it lies on: a list that changes later stays where it is.
  const [height, setHeight] = useState<number>();
  const measured = height !== undefined;
  const [choice, setChoice] = useState({ count: 0, x: 0, y: 0 });
  const choose = useCallback((x: number, y: number) => setChoice((last) => ({ count: last.count + 1, x, y })), []);
  useBackLayer(open, onClose);

  const rows = useRef(new Map<string, MenuRow>());
  const spots = useSharedValue<{ id: string; y: number; height: number; off: boolean }[]>([]);
  const menuRows = useMemo(() => {
    const tell = () => {
      spots.value = [...rows.current].map(([id, { y, height, off }]) => ({ id, y, height, off }));
    };
    return {
      place: (id: string, row: MenuRow) => {
        rows.current.set(id, row);
        tell();
      },
      remove: (id: string) => {
        rows.current.delete(id);
        tell();
      },
    };
  }, []);
  const pick = useCallback((id: string, x: number, y: number) => {
    const row = rows.current.get(id);
    if (!row || row.off) return;
    choose(x, y);
    row.run();
  }, []);
  const [scrolls, setScrolls] = useState(false);
  const scrolled = useSharedValue(0);
  const hovered = useSharedValue(-1);
  const holding = useSharedValue(false);
  const dragged = useSharedValue(false);
  const held = useSharedValue(0);
  const pullX = useSharedValue(0);
  const pullY = useSharedValue(0);

  useEffect(() => {
    if (!measured) return;
    const shape = [
      [reach, REACH],
      [size, SIZE],
      [reachAcross, REACH_ACROSS],
      [sizeAcross, SIZE_ACROSS],
    ] as const;
    closing.value = !open;
    if (open) {
      left.value = 1;
      poured.value = still ? 1 : withSpring(1, OPEN);
      for (const [value, spring] of shape) value.value = still ? 1 : withSpring(1, spring);
      return;
    }
    anchor?.body?.node.current?.measureInWindow((x, y, width, height) => setHome({ ...anchor, x, y, width, height }));
    for (const [value] of shape) value.value = still ? 0 : withSpring(0, CLOSE);
    poured.value = still ? 0 : withSpring(0, CLOSE);
  }, [open, measured]);

  // The control is drawn again under the glass that landed on it, which then fades off: nothing changes in one frame.
  useAnimatedReaction(
    () => closing.value && poured.value <= MENU.landed,
    (landed) => {
      if (!landed) return;
      left.value = withTiming(0, still ? { duration: 0 } : HAND_OVER, (done) => {
        "worklet";
        if (done) scheduleOnRN(onGone);
      });
    },
  );

  const { maxHeight, origin: _origin, ...position } = placeMenu(anchor, screen, insets, WIDTH, height);
  const screenHeight = screen.height;
  // Worklets copy what they capture: numbers only, never the body, whose elements can't be copied.
  const from = home && { x: home.x, y: home.y, width: home.width, height: home.height };
  const body = anchor?.body;

  // The control stands aside once the menu's glass has its place, and takes over again when that glass lands on it.
  const away = body?.away;
  useAnimatedReaction(
    () => poured.value > (open ? 0.001 : MENU.landed),
    (covered) => {
      if (away) away.value = covered ? 1 : 0;
    },
  );
  // A menu taken off the screen while open must still give its control back.
  useEffect(
    () => () => {
      if (away) away.value = 0;
    },
    [],
  );

  const shape = useDerivedValue(() => {
    const height = tall.value;
    const top = position.top ?? screenHeight - (position.bottom ?? 0) - height;
    const control = from ?? { x: position.left + WIDTH / 2, y: top + height / 2, width: 0, height: 0 };
    const menu = { x: position.left, y: top, width: WIDTH, height };
    return { ...pour(poured.value, reach.value, size.value, reachAcross.value, sizeAcross.value, control, menu), menuTop: top };
  });
  const corner = useDerivedValue(() => shape.value.corner);
  const hybrid = useHybrid();
  const grown = useDerivedValue(() => smooth(0, MENU.frostTo, poured.value));

  useAnimatedReaction(
    () => menuFinger.value,
    (finger) => {
      if (finger.down && open) {
        const dx = finger.x - finger.startX;
        const dy = finger.y - finger.startY;
        if (!holding.value) {
          holding.value = true;
          dragged.value = false;
          held.value = withSpring(still ? 0 : 1, PULL_FOLLOW);
        }
        if (Math.abs(dx) > DRAG_SLOP || Math.abs(dy) > DRAG_SLOP) dragged.value = true;
        const top = shape.value.menuTop;
        const y = finger.y - top + scrolled.value;
        // Rows scrolled out of the menu still have a place, past its ends.
        const inside = finger.x >= position.left && finger.x <= position.left + WIDTH && finger.y >= top && finger.y <= top + tall.value;
        const at = dragged.value && inside && poured.value > 0.5 ? spots.value.findIndex((row) => !row.off && y >= row.y && y < row.y + row.height) : -1;
        if (at !== hovered.value) {
          hovered.value = at;
          if (at >= 0) scheduleOnRN(tick);
        }
        pullX.value = withSpring(still ? 0 : rubberBand(dx, PULL_REACH, PULL_GIVE), PULL_FOLLOW);
        pullY.value = withSpring(still ? 0 : rubberBand(dy, PULL_REACH, PULL_GIVE), PULL_FOLLOW);
        return;
      }
      if (!holding.value) return;
      holding.value = false;
      const row = spots.value[hovered.value];
      hovered.value = -1;
      held.value = withSpring(0, PULL_WOBBLE);
      pullX.value = withSpring(0, PULL_WOBBLE);
      pullY.value = withSpring(0, PULL_WOBBLE);
      if (row && open) scheduleOnRN(pick, row.id, finger.x, finger.y);
    },
  );
  const hover = useAnimatedStyle(() => {
    const row = spots.value[hovered.value];
    return { opacity: row ? 1 : 0, top: row?.y ?? 0, height: row?.height ?? 0 };
  });

  // A press or drag on the menu itself. A tap is the row's own.
  const touch = usePanGesture({
    enabled: open && !scrolls,
    minDistance: DRAG_SLOP,
    onBegin: (event) => {
      menuFinger.value = { down: true, x: event.absoluteX, y: event.absoluteY, startX: event.absoluteX, startY: event.absoluteY };
    },
    onUpdate: (event) => {
      menuFinger.value = { ...menuFinger.value, x: event.absoluteX, y: event.absoluteY };
    },
    onFinalize: () => {
      menuFinger.value = { ...menuFinger.value, down: false };
    },
  });
  const label = useAnimatedStyle(() => {
    const away = open ? smooth(MENU.labelFrom, MENU.labelTo, poured.value) : smooth(MENU.returnFrom, MENU.returnTo, poured.value);
    // Coming back, it forms inside the glass and rides it home.
    const ride = open ? 0 : smooth(0, MENU.returnTo, poured.value);
    const { left: edge, top, width, height } = shape.value;
    const x = from?.x ?? 0;
    const y = from?.y ?? 0;
    return {
      opacity: 1 - away,
      filter: away > 0 ? [{ blur: MENU.labelBlur * away }] : [],
      transform: [
        { translateX: x - edge + ride * (edge + width / 2 - x - (from?.width ?? 0) / 2) },
        { translateY: y - top + ride * (top + height / 2 - y - (from?.height ?? 0) / 2) },
      ],
    };
  });
  const box = useAnimatedStyle(() => ({
    left: shape.value.left,
    top: shape.value.top,
    width: shape.value.width,
    height: shape.value.height,
    opacity: left.value,
    transform: [
      { translateX: pullX.value },
      { translateY: pullY.value },
      { scaleX: 1 + 0.01 * held.value + 0.002 * Math.abs(pullX.value) - 0.001 * Math.abs(pullY.value) },
      { scaleY: 1 + 0.01 * held.value + 0.002 * Math.abs(pullY.value) - 0.001 * Math.abs(pullX.value) },
    ],
  }));
  // With no control's glass under it, the menu's own stays until the whole of it fades off: a painted control comes back over it.
  const thaws = body !== undefined && !body.face;
  const frost = useAnimatedStyle(() => ({ opacity: open || !thaws ? 1 : smooth(MENU.landed, MENU.thaw, poured.value) }));
  const clip = useAnimatedStyle(() => ({ borderRadius: shape.value.corner }));
  // Laid out once, where the menu ends up: only the glass around it moves.
  const content = useAnimatedStyle(() => {
    const shown = open ? smooth(MENU.contentFrom, MENU.contentTo, poured.value) : smooth(MENU.leaveFrom, MENU.leaveTo, poured.value);
    const far = Math.min(1, Math.max(0, (poured.value - MENU.contentZoomFrom) / (1 - MENU.contentZoomFrom)));
    const scale = open ? 1 + MENU.contentZoom * (1 - far) ** 1.5 : 1 - MENU.leaveShrink * (1 - Math.min(1, Math.max(0, poured.value)));
    return {
      opacity: shown,
      filter: shown > 0 && shown < 1 ? [{ blur: MENU.contentBlur * (1 - shown) }] : [],
      transform: [
        { translateX: position.left - shape.value.left },
        { translateY: shape.value.menuTop - shape.value.top },
        { scale: shown > 0 ? scale : 1 },
      ],
    };
  });

  return (
    <OnStage value={onStage}>
      {open ? <Pressable accessibilityLabel="Close" style={popoverStyles.outside} onPress={onClose} /> : null}
      <Animated.View style={[popoverStyles.panel, box]} pointerEvents={open ? "box-none" : "none"}>
        {measured && hybrid ? (
          <MorphGlass dark={onStage} corner={corner} grown={grown} choice={choice} control={from?.height ?? POPOVER_RADIUS * 2} style={StyleSheet.absoluteFill} />
        ) : null}
        {/* The control's own glass, which the menu's gives way to on the way back. */}
        {measured && !hybrid && !open && thaws ? (
          <MorphGlass kind={onStage ? "media" : "control"} corner={corner} choice={NO_CHOICE} control={from?.height ?? POPOVER_RADIUS * 2} style={StyleSheet.absoluteFill} />
        ) : null}
        {measured && !hybrid ? (
          <Animated.View style={[StyleSheet.absoluteFill, frost]}>
            <MorphGlass dark={onStage} corner={corner} choice={choice} control={from?.height ?? POPOVER_RADIUS * 2} style={StyleSheet.absoluteFill} />
          </Animated.View>
        ) : null}
        {from && body ? (
          <Animated.View
            style={[popoverStyles.label, { width: from.width, height: from.height }, label]}
            pointerEvents="none"
            importantForAccessibility="no-hide-descendants"
          >
            {/* A painted control's paint goes and comes with its words, as on the PC, and the glass of the menu lies ready behind it. */}
            {body.face ? <View style={[StyleSheet.absoluteFill, body.face, { borderRadius: from.height / 2 }]} /> : null}
            {body.label}
          </Animated.View>
        ) : null}
        {/* Clips what scrolls, not the glass's shadow. */}
        <GestureDetector gesture={touch}>
          <Animated.View style={[popoverStyles.clip, clip]} collapsable={false}>
            <Animated.View
              // It settles from the edge by the control.
              style={[popoverStyles.content, { transformOrigin: position.top === undefined ? "bottom" : "top" }, content]}
              onLayout={(event) => {
                tall.value = event.nativeEvent.layout.height;
                if (!measured) setHeight(event.nativeEvent.layout.height);
              }}
            >
              <ChoiceLight value={choose}>
                <InMenu value={menuRows}>
                  <ScrollView
                    bounces={false}
                    scrollEnabled={scrolls}
                    onContentSizeChange={(_, height) => setScrolls(height > maxHeight + 1)}
                    onScroll={(event) => {
                      scrolled.value = event.nativeEvent.contentOffset.y;
                    }}
                    scrollEventThrottle={16}
                    keyboardShouldPersistTaps="handled"
                    style={{ maxHeight }}
                    contentContainerStyle={popoverStyles.padding}
                  >
                    <Hover style={hover} />
                    {children}
                  </ScrollView>
                </InMenu>
              </ChoiceLight>
            </Animated.View>
          </Animated.View>
        </GestureDetector>
      </Animated.View>
    </OnStage>
  );
}

const popoverStyles = StyleSheet.create({
  panel: { position: "absolute", left: 0, top: 0, width: 1, height: 1 },
  label: { position: "absolute", left: 0, top: 0 },
  // Barely there: a gesture reaches past a view with no background, to the photo or the grid under it.
  outside: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.004)" },
  clip: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  content: { position: "absolute", left: 0, top: 0, width: WIDTH },
  padding: { paddingVertical: 6 },
});

/**
 * GlassDialog (src/components/liquid-glass/glass-dialog.tsx): a pane of glass in the middle of a dimmed screen. It
 * springs up from a little smaller, past its size and back, and sinks away quickly when it closes.
 */
function Dialog({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const { present, shown, gone } = usePresence(open, children);
  if (!present) return null;
  return (
    <Portal>
      <DialogPane open={open} onClose={onClose} onGone={gone}>
        {shown}
      </DialogPane>
    </Portal>
  );
}

const DIALOG_IN = glassSpring(16, 0.6);
const DIALOG_FADE = { duration: 200, easing: Easing.bezier(0, 0, 0.58, 1), reduceMotion: ReduceMotion.System };
const DIALOG_OUT = { duration: 150, easing: Easing.bezier(0.23, 1, 0.32, 1), reduceMotion: ReduceMotion.System };
const DIALOG_WIDTH = 320;

function DialogPane({ open, onClose, onGone, children }: { open: boolean; onClose: () => void; onGone: () => void; children: ReactNode }) {
  const colors = useColors();
  const { material } = useLook();
  const m = useOverlayScheme();
  const scale = useSharedValue(0.92);
  const shown = useSharedValue(0);
  useBackLayer(open, onClose);
  useEffect(() => {
    if (material) {
      // Material's dialog fades in while growing a little, on the emphasized curves.
      if (open) {
        scale.value = 0.9;
        scale.value = withTiming(1, M3.enter);
        shown.value = withTiming(1, M3.enter);
        return;
      }
      shown.value = withTiming(0, M3.exit, (done) => {
        "worklet";
        if (done) scheduleOnRN(onGone);
      });
      return;
    }
    if (open) {
      scale.value = 0.92;
      scale.value = withSpring(1, DIALOG_IN);
      shown.value = withTiming(1, DIALOG_FADE);
      return;
    }
    scale.value = withTiming(0.97, DIALOG_OUT);
    shown.value = withTiming(0, DIALOG_OUT, (done) => {
      "worklet";
      if (done) scheduleOnRN(onGone);
    });
  }, [open]);
  const dim = useAnimatedStyle(() => ({ opacity: shown.value }));
  const pane = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scale: scale.value }] }));
  if (material) {
    // Stays above the keyboard while a name is typed into it.
    return (
      <KeyboardAvoidingView behavior="padding" style={[StyleSheet.absoluteFill, dialogStyles.middle]} pointerEvents={open ? "box-none" : "none"}>
        <Animated.View style={[StyleSheet.absoluteFill, sheetStyles.materialDim, dim]}>
          <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
        <Animated.View accessibilityViewIsModal style={[dialogStyles.material, { backgroundColor: m.surfaceContainerHigh }, pane]}>
          {children}
        </Animated.View>
      </KeyboardAvoidingView>
    );
  }
  return (
    <View style={[StyleSheet.absoluteFill, dialogStyles.middle]} pointerEvents={open ? "box-none" : "none"}>
      <Animated.View style={[StyleSheet.absoluteFill, dialogStyles.dim, dim]}>
        <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      <Animated.View accessibilityViewIsModal style={[dialogStyles.pane, pane]}>
        <PaneBody ground={colors.surface} sheen style={dialogStyles.inside}>
          {children}
        </PaneBody>
      </Animated.View>
    </View>
  );
}

const dialogStyles = StyleSheet.create({
  middle: { alignItems: "center", justifyContent: "center" },
  dim: { backgroundColor: "rgba(0,0,0,0.3)" },
  pane: { width: DIALOG_WIDTH, maxWidth: "88%" },
  // PANE_LAYOUT in glass-dialog.tsx: corners of 38 around 48 dp capsules 14 in from the edge share one middle.
  inside: { paddingHorizontal: 14, paddingTop: 23, paddingBottom: 14, gap: space.screen },
  // Material's basic dialog: 28 dp corners, 24 dp inside, between 280 and 560 dp wide.
  material: { minWidth: 280, maxWidth: 560, width: "86%", borderRadius: 28, padding: 24, gap: 16 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 8, marginRight: -12 },
});

const MATERIAL_MENU_WIDTH = 248;
/** Material's menu shadow, elevation level 2. */
const MATERIAL_MENU_SHADOW = "0 1px 2px rgba(0,0,0,0.3), 0 2px 6px 2px rgba(0,0,0,0.15)";

/**
 * Material's menu: a plain panel in the container colour next to the control that opened it, growing out of the
 * corner by that control and fading in, then fading out quicker when it closes. Groups are split by a line.
 */
function MaterialMenu({ open, onClose, onStage, children }: PopoverProps) {
  const { present, shown, gone } = usePresence(open, children);
  const opening = useOpening(open);
  if (!present) return null;
  return (
    <Portal>
      <MaterialPopup key={opening} open={open} onClose={onClose} onStage={onStage} onGone={gone}>
        {shown}
      </MaterialPopup>
    </Portal>
  );
}

function MaterialPopup({ open, onClose, onGone, onStage = false, children }: PopoverProps & { onGone: () => void }) {
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { still } = useLook();
  const m = useOverlayScheme(onStage);
  const [anchor] = useState(lastAnchor);
  const [height, setHeight] = useState<number>();
  const measured = height !== undefined;
  const shown = useSharedValue(0);
  useBackLayer(open, onClose);
  useEffect(() => {
    if (open) {
      if (measured) shown.value = still ? 1 : withTiming(1, M3.enter);
      return;
    }
    shown.value = withTiming(0, still ? { duration: 0 } : M3.exit, (done) => {
      "worklet";
      if (done) scheduleOnRN(onGone);
    });
  }, [open, measured]);
  const { maxHeight, origin, ...position } = placeMenu(anchor, screen, insets, MATERIAL_MENU_WIDTH, height);
  const grow = useAnimatedStyle(() => ({ opacity: Math.min(1, shown.value * 1.5), transform: [{ scale: 0.8 + 0.2 * shown.value }] }));
  const groups = groupRows(children);
  return (
    <OnStage value={onStage}>
      {open ? <Pressable accessibilityLabel="Close" style={popoverStyles.outside} onPress={onClose} /> : null}
      <Animated.View
        style={[materialMenuStyles.panel, position, { backgroundColor: m.surfaceContainer, transformOrigin: origin }, grow]}
        pointerEvents={open ? "auto" : "none"}
        onLayout={(event) => {
          if (!measured) setHeight(event.nativeEvent.layout.height);
        }}
      >
        {/* Clips what scrolls, not the shadow. */}
        <View style={materialMenuStyles.clip}>
          <InMaterialMenu value>
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={{ maxHeight }} contentContainerStyle={materialMenuStyles.padding}>
              {groups.map((group, index) => (
                <View key={group.heading?.key ?? index}>
                  {index > 0 ? <View style={[materialMenuStyles.divider, { backgroundColor: m.outlineVariant }]} /> : null}
                  {group.heading}
                  {group.rows}
                </View>
              ))}
            </ScrollView>
          </InMaterialMenu>
        </View>
      </Animated.View>
    </OnStage>
  );
}

const materialMenuStyles = StyleSheet.create({
  panel: { position: "absolute", width: MATERIAL_MENU_WIDTH, borderRadius: 16, boxShadow: MATERIAL_MENU_SHADOW },
  clip: { borderRadius: 16, overflow: "hidden" },
  padding: { paddingVertical: 8 },
  divider: { height: 1, marginVertical: 8 },
});

/** A glass menu's groups, with a line between them. The rows stay side by side, for a dragged finger to find. */
function MenuGroups({ children }: { children: ReactNode }) {
  const colors = useColors();
  return groupRows(children).map((group, index) => (
    <Fragment key={group.heading?.key ?? index}>
      {index > 0 ? <View style={[sheetStyles.menuSeparator, { backgroundColor: withAlpha(colors.ink, 0.15) }]} /> : null}
      {group.heading}
      {group.rows}
    </Fragment>
  ));
}

/** A list of choices: a sheet from the bottom in Classic, a menu out of its button in Liquid Glass and Material. */
export function Menu({ open, onClose, onStage, children }: PopoverProps) {
  const { glass, material } = useLook();
  if (material) {
    return (
      <MaterialMenu open={open} onClose={onClose} onStage={onStage}>
        {children}
      </MaterialMenu>
    );
  }
  if (glass) {
    return (
      <Popover open={open} onClose={onClose} onStage={onStage}>
        <MenuGroups>{children}</MenuGroups>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onClose={onClose} onStage={onStage}>
      <SheetGroups>{children}</SheetGroups>
    </Sheet>
  );
}

interface Question {
  title: string;
  body: string;
  action: string;
  onConfirm: () => void;
  /** The other answer's label, Cancel unless given. */
  cancel?: string;
  /** Runs for that answer, and when the question is dismissed. */
  onCancel?: () => void;
}

let ask: ((question: Question) => void) | null = null;

/** Asks before something that can't be undone. */
export function confirm(question: Question) {
  ask?.(question);
}

/** Classic asks from a bottom sheet, as the PC's phone pages do; Liquid Glass from the control that was pressed. */
export function ConfirmHost() {
  const { glass, material } = useLook();
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);

  useEffect(() => {
    ask = (next) => {
      setQuestion(next);
      setOpen(true);
    };
    return () => {
      ask = null;
    };
  }, []);

  const close = () => setOpen(false);
  const dismissed = () => {
    close();
    question?.onCancel?.();
  };
  const confirmed = () => {
    close();
    question?.onConfirm();
  };
  const cancel = question?.cancel ?? "Cancel";
  const content = (
    <>
      <View style={[confirmStyles.words, glass && confirmStyles.glassWords]}>
        <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
          {question?.title}
        </Text>
        <Text style={[glass ? confirmStyles.glassBody : type.body, { color: colors.ink2 }]}>{question?.body}</Text>
      </View>
      <View style={[confirmStyles.buttons, glass && confirmStyles.glassButtons]}>
        <SecondaryButton plain label={cancel} onPress={dismissed} style={confirmStyles.fill} />
        {glass ? (
          // The PC's alert: the answer that was asked for is the solid one, in red here, as each of these removes something.
          <PrimaryButton danger label={question?.action ?? ""} onPress={confirmed} style={confirmStyles.fill} />
        ) : (
          <SecondaryButton danger label={question?.action ?? ""} onPress={confirmed} style={confirmStyles.fill} />
        )}
      </View>
    </>
  );

  if (material) {
    // Material's dialog: a headline, the body in the variant colour, and text buttons at the end.
    return (
      <Dialog open={open} onClose={dismissed}>
        <Text accessibilityRole="header" style={[materialType.headlineSmall, { color: colors.ink }]}>
          {question?.title}
        </Text>
        <Text style={[materialType.bodyMedium, { color: colors.ink2 }]}>{question?.body}</Text>
        <View style={dialogStyles.actions}>
          <MaterialTextButton label={cancel} onPress={dismissed} />
          <MaterialTextButton label={question?.action ?? ""} danger onPress={confirmed} />
        </View>
      </Dialog>
    );
  }
  if (glass) {
    return (
      <Dialog open={open} onClose={dismissed}>
        {content}
      </Dialog>
    );
  }
  return (
    <Sheet open={open} onClose={dismissed}>
      <View style={confirmStyles.sheet}>{content}</View>
    </Sheet>
  );
}

const confirmStyles = StyleSheet.create({
  fill: { flex: 1 },
  words: { gap: space.tight },
  sheet: { paddingHorizontal: space.screen, paddingTop: space.tight, gap: space.screen },
  buttons: { flexDirection: "row", gap: space.small },
  glassWords: { paddingHorizontal: 8, gap: 6 },
  glassBody: { fontSize: 15, lineHeight: 20 },
  glassButtons: { gap: 10, marginTop: 10 },
});
