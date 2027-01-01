import { rubberBand } from "@grabberx/shared/lib/motion-core";
import { Children, createContext, Fragment, isValidElement, use, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, Key, ReactElement, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, useColorScheme, useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, Easing, ReduceMotion, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { cornerStyle, evenly, PIECE_GAP, rowCorners } from "../core/expressive";
import { titleCase, placeMenu } from "../core/look";
import { withAlpha } from "../core/material-color";
import type { MaterialScheme } from "../core/material-color";
import { closingTime, openingTime, rowIn, rowsOutTime, SWELL_GAP, swellAt, swellOf, swellShape } from "../core/menu-motion";
import type { Swell } from "../core/menu-motion";
import { CARRY } from "../gallery/zoom";
import { triggerHaptic } from "../state/haptics";
import { isSameAnchor, lastAnchor } from "./anchor";
import { PrimaryButton, SecondaryButton, useFieldFill } from "./controls";
import { FaceSheen, Glass, SwellGlass, useHybrid, useRealGlass } from "./glass";
import { CheckIcon } from "./icons";
import type { IconProps } from "./icons";
import { DRAG_SLOP, menuFinger, tick } from "./menu-finger";
import { useGlassSettings, useLook, useMaterialSchemes } from "./look";
import { MaterialTextButton, Morph } from "./material";
import { BASE, EXIT, FAST, glassSpring, M3, PressGround, QUICK, SPRING } from "./motion";
import { Portal, useBackLayer } from "./portal";
import { Text, TextInput } from "./text";
import { materialType, OnStage, radius, space, STAGE, TOUCH, type, useColors, useMaterial, useShape } from "./theme";
import type { Colors } from "./theme";

/** A sheet let go of closes when it is headed for more than this much of its height, and stays when it moves up. */
const LEAVES_AT = 0.4;
const TURNED_BACK = -100;
/** The top of a sheet that takes a drag: all of its header, or its handle alone once what is under it has scrolled. */
const HEADER_DRAG = 72;
const HANDLE_DRAG = 24;
const SHEET_RADIUS = 38;
const FLOAT_GAP = 8;
const STAGE_LINE = "rgba(252,252,252,0.2)";
/** A sheet on its way out, for what moves with it. */
export const SHEET_EXIT = BASE;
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
 * Counts the controls a menu has come out of. One that is opened from another control while it still goes back to the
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
  /** Room at its end for what lies over its foot, such as a toolbar. */
  foot?: number;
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

function Panel({ open, onClose: close, onGone, scrim = true, onHeight, inline, foot = 0, onStage, held = false, children }: SheetProps & { onGone: () => void }) {
  const colors = useColors();
  const safe = useSafeAreaInsets();
  const insets = inline ? { ...safe, bottom: 0 } : safe;
  const { glass, material } = useLook();
  const m = useOverlayScheme(onStage);
  const rise = () => withSpring(0, material ? M3.rise : SPRING.sheet);
  const onClose = () => {
    if (!held) close();
  };
  const screen = useWindowDimensions().height;
  const size = useSharedValue(screen);
  const offset = useSharedValue(screen);
  const dim = useSharedValue(0);
  const risen = useRef(false);
  const grabbed = useSharedValue(0);
  // Thrown down by a finger, which has sent it on its way already.
  const thrown = useSharedValue(false);
  const [atTop, setAtTop] = useState(true);
  const below = FLOAT_GAP + insets.bottom;

  useBackLayer(open, onClose);

  useEffect(() => {
    if (open) {
      thrown.value = false;
      if (!risen.current) return;
      offset.value = rise();
      dim.value = withTiming(1, BASE);
      return;
    }
    onHeight?.(0);
    dim.value = withTiming(0, FAST);
    const landed = (done?: boolean) => {
      "worklet";
      if (done) scheduleOnRN(onGone);
    };
    const away = size.value + below;
    // The spring keeps the speed the finger's own one has now.
    offset.value = thrown.value ? withSpring(away, { ...SPRING.sheet, overshootClamping: true }, landed) : withTiming(away, SHEET_EXIT, landed);
  }, [open]);

  const drag = usePanGesture({
    activeOffsetY: atTop ? 4 : [-4, 4],
    hitSlop: { top: 0, height: atTop ? HEADER_DRAG : HANDLE_DRAG },
    // Caught on its way, it goes on from where it is.
    onActivate: () => {
      cancelAnimation(offset);
      grabbed.value = offset.value;
    },
    onUpdate: (event) => {
      const dy = grabbed.value + event.translationY;
      offset.value = dy > 0 ? dy : -rubberBand(-dy, 120);
      dim.value = Math.min(1, Math.max(0, 1 - dy / size.value));
    },
    onDeactivate: (event) => {
      const { velocityY } = event;
      if (!held && !event.canceled && velocityY > TURNED_BACK && offset.value + velocityY * CARRY > size.value * LEAVES_AT) {
        thrown.value = true;
        offset.value = withSpring(size.value + below, { ...SPRING.sheet, overshootClamping: true, velocity: velocityY });
        scheduleOnRN(onClose);
      } else {
        offset.value = withSpring(0, { ...SPRING.release, velocity: event.canceled ? 0 : velocityY });
        dim.value = withTiming(1, FAST);
      }
    },
  });

  const slide = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  const shade = useAnimatedStyle(() => ({ opacity: dim.value }));

  const content = (
    <>
        <View style={material ? sheetStyles.materialHandle : sheetStyles.handle}>
          {material ? (
            <View style={[sheetStyles.materialGrabber, { backgroundColor: withAlpha(m.onSurfaceVariant, 0.4) }]} />
          ) : (
            <View style={[sheetStyles.grabber, { backgroundColor: onStage ? STAGE_LINE : colors.fill }]} />
          )}
        </View>
      <ScrollView
        bounces={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onScroll={(event) => setAtTop(event.nativeEvent.contentOffset.y <= 0)}
        style={sheetStyles.scroll} contentContainerStyle={{ paddingBottom: glass && !onStage ? space.medium : Math.max(space.screen, insets.bottom) + foot }}>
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
        <GestureDetector gesture={drag}>
        <Animated.View
          collapsable={false}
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
        </GestureDetector>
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
    <Arrive>
      <Text style={[type.small, menu ? sheetStyles.menuHeading : glass ? sheetStyles.glassHeading : sheetStyles.heading, { color: colors.ink2 }]} numberOfLines={1}>
        {/* A name is shown as it is written. */}
        {glass && !exact ? titleCase(children) : children}
      </Text>
    </Arrive>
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
  const scheme = useMaterial();
  const shape = useShape();
  const choose = use(ChoiceLight);
  const menu = use(InMenu);
  const color = disabled ? colors.ink3 : danger ? colors.danger : colors.ink;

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
    // Material's menu item, or a 56 dp list item in a sheet: an icon in the variant colour, corners for the press, and the
    // chosen one in a shape and a colour of its own with a check at the end.
    const m = scheme;
    const on = checked === true;
    const ink = on ? (materialMenu ? m.onTertiaryContainer : m.onSecondaryContainer) : color;
    const quiet = disabled ? colors.ink3 : on ? ink : colors.ink2;
    return (
      <Morph
        accessibilityRole={checked === undefined ? "button" : "radio"}
        accessibilityState={checked === undefined ? { disabled } : { checked, disabled }}
        disabled={disabled}
        rest={evenly(on ? (materialMenu ? 12 : 16) : 4)}
        pressed={evenly(materialMenu ? 12 : 16)}
        fill={on ? (materialMenu ? m.tertiaryContainer : m.secondaryContainer) : "transparent"}
        ink={ink}
        onPress={onPress}
        style={[sheetStyles.row, materialMenu ? sheetStyles.materialMenuRow : sheetStyles.materialRow]}
      >
        {Icon ? <Icon color={danger && !disabled ? colors.danger : quiet} size={materialMenu ? 20 : 24} /> : null}
        <View style={sheetStyles.fill}>
          <Text style={[materialType.bodyLarge, { color: ink }]}>{label}</Text>
          {hint ? <Text style={[materialType.bodySmall, { color: on ? ink : colors.ink2 }]}>{hint}</Text> : null}
        </View>
        {checked ? <CheckIcon color={ink} size={20} /> : null}
      </Morph>
    );
  }
  return (
    <PressGround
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
      ground={menu ? menuFill(colors) : colors.pressed}
      style={[sheetStyles.row, menu ? sheetStyles.menuRow : glass && [sheetStyles.glassRow, { borderRadius: shape.input }]]}
    >
      <Arrive style={[sheetStyles.rowInside, menu && sheetStyles.menuRowInside]}>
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
      </Arrive>
    </PressGround>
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
  const painted = useFieldFill();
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
          placeholderTextColor={colors.ink2}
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
  // Android softens the edges of a view with round corners: without the pixel more at each side the photo shines through there.
  stage: { backgroundColor: STAGE, borderColor: STAGE_LINE, marginHorizontal: -1 },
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
  rowInside: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium },
  menuRowInside: { gap: 10 },
  menuRow: { minHeight: TOUCH, marginHorizontal: 6, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16 },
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
  materialHeading: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  materialRow: { minHeight: 56, gap: 16, paddingHorizontal: 16, marginHorizontal: 8 },
  // 48 and not the 44 of its tokens, which count on a 4 dp gap for the finger.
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
  /** Which list of a menu with several shows: the first is its main one. Another one slides in from the side it lies on. */
  page?: { name: string; first: boolean };
}

const PAGE_SLIDE = 12;

function usePageTurn(open: boolean, page: PopoverProps["page"]) {
  const { still } = useLook();
  const away = useSharedValue(0);
  const last = useRef({ open, name: page?.name });
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { open, name: page?.name };
    // One that opens on another list than it last showed has nowhere to slide from.
    if (!open || !before.open || !page || before.name === page.name) return;
    away.value = page.first ? -1 : 1;
    away.value = withTiming(0, { ...QUICK, reduceMotion: ReduceMotion.Never });
  }, [open, page?.name]);
  return useAnimatedStyle(() => ({ opacity: 1 - Math.abs(away.value), transform: [{ translateX: still ? 0 : PAGE_SLIDE * away.value }] }), [still]);
}

/** A glass panel that swells out of the control that opened it, and goes back into it. */
export function Popover({ open, children, onClose, onStage, page }: PopoverProps) {
  const { present, shown, gone } = usePresence(open, children);
  const opening = useOpening(open);
  if (!present) return null;
  return (
    <Portal>
      <Bubble key={opening} open={open} onClose={onClose} onStage={onStage} page={page} onGone={gone}>
        {shown}
      </Bubble>
    </Portal>
  );
}

/** A row of a menu says where it was pressed, for the light around a choice. */
const ChoiceLight = createContext<((x: number, y: number) => void) | null>(null);

interface MenuRow {
  y: number;
  height: number;
  off: boolean;
  run: () => void;
}

/** The rows of a glass menu rise one after another once it is nearly open: how long since the first began. */
const Arriving = createContext<{ rows: SharedValue<number>; upwards: boolean } | null>(null);
const RowTurn = createContext(0);

function Arrive({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const arriving = use(Arriving);
  return arriving ? (
    <ArrivingView rows={arriving.rows} style={style}>
      {children}
    </ArrivingView>
  ) : (
    <View style={style}>{children}</View>
  );
}

function ArrivingView({ rows, style, children }: { rows: SharedValue<number>; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const turn = use(RowTurn);
  const rising = useAnimatedStyle(() => {
    const shown = rowIn(rows.value, turn);
    return { opacity: shown, transform: [{ translateY: 6 * (1 - shown) }] };
  });
  return <Animated.View style={[style, rising]}>{children}</Animated.View>;
}

/** Set inside a Material menu, whose rows are its menu items. */
const InMaterialMenu = createContext(false);

/** Set inside a menu: rows are compact, and say where they lie so that a dragged finger can choose one. */
const InMenu = createContext<{ place: (id: string, row: MenuRow) => void; remove: (id: string) => void } | null>(null);

/** A dragged finger takes the menu a little way after it; let go, the menu wobbles back (PULL in engine.ts). */
const PULL_REACH = 12;
const PULL_GIVE = 0.35;
const PULL_FOLLOW = glassSpring((2 * Math.PI) / 0.2, 1);
const PULL_WOBBLE = glassSpring((2 * Math.PI) / 0.5, 1 - 0.42);

/** The row under the finger in a glass menu: `bg-current/10` on the PC. */
const menuFill = (colors: Colors) => withAlpha(colors.ink, 0.1);

function Hover({ style }: { style: object }) {
  const colors = useColors();
  return <Animated.View style={[sheetStyles.hover, { backgroundColor: menuFill(colors) }, style]} pointerEvents="none" />;
}

function Bubble({ open, onClose, onGone, onStage = false, page, children }: PopoverProps & { onGone: () => void }) {
  const turn = usePageTurn(open, page);
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { still } = useLook();
  const [anchor] = useState(lastAnchor);
  // Where the glass goes back to: the control as it is by then, which a new value may have made wider.
  const [home, setHome] = useState(anchor);
  /** Seconds into the opening. Closing, it runs back. */
  const at = useSharedValue(0);
  const swell = useSharedValue<Swell | null>(null);
  const left = useSharedValue(1);
  const tall = useSharedValue(0);
  // Its height as it opened, which decides the side it lies on: a list that changes later stays where it is.
  const [height, setHeight] = useState<number>();
  const [heightNow, setHeightNow] = useState(0);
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
  const { tempo } = useGlassSettings();
  const [scrolls, setScrolls] = useState(false);
  const scrolled = useSharedValue(0);
  const hovered = useSharedValue(-1);
  const holding = useSharedValue(false);
  const dragged = useSharedValue(false);
  const held = useSharedValue(0);
  const pullX = useSharedValue(0);
  const pullY = useSharedValue(0);

  const body = anchor?.body;
  // A control of glass and its menu are one body for a moment. Paint has nothing to hold on with.
  const necked = useRealGlass() && body !== undefined && !body.painted;
  const { maxHeight, origin: _origin, ...position } = placeMenu(anchor, screen, insets, WIDTH, height, SWELL_GAP);
  const top = position.top ?? screen.height - (position.bottom ?? 0) - heightNow;
  const place = { x: position.left, y: top, width: WIDTH, height: heightNow };
  // Worklets copy what they capture: numbers only, never the body, whose ref can't be copied. A menu that hangs from nothing opens from its own middle.
  const from = home ? { x: home.x, y: home.y, width: home.width, height: home.height } : { x: place.x + WIDTH / 2, y: top, width: 0, height: 0 };
  const upwards = top < from.y;

  useEffect(() => {
    if (!measured) return;
    if (open) {
      left.value = 1;
      const made = swellOf(from, place, POPOVER_RADIUS, rows.current.size, necked);
      swell.value = made;
      if (still) at.value = made.length;
      else at.value = withTiming(made.length, { duration: openingTime(made, at.value, tempo), easing: Easing.linear, reduceMotion: ReduceMotion.System });
      return;
    }
    anchor?.body?.node.current?.measureInWindow((x, y, width, height) => setHome({ ...anchor, x, y, width, height }));
    const landed = (done?: boolean) => {
      "worklet";
      if (!done) return;
      if (nods) nods.value += 1;
      scheduleOnRN(onGone);
    };
    const begun = Math.min(at.value, swell.value?.settled ?? 0);
    at.value = begun;
    left.value = withTiming(0, { duration: still ? 0 : rowsOutTime(tempo), easing: Easing.linear });
    // Backwards at an even pace: the opening began from standing still, so this ends in standing still.
    at.value = withTiming(0, { duration: still ? 0 : closingTime(begun, tempo), easing: Easing.linear, reduceMotion: ReduceMotion.System }, landed);
  }, [open, measured]);

  const shape = useDerivedValue(() => {
    const made = swell.value;
    return swellShape(made ? swellAt(made.open, at.value) : 0, made ? swellAt(made.bridge, at.value) : 0, from, place, POPOVER_RADIUS);
  });
  const rising = useDerivedValue(() => (swell.value ? swellAt(swell.value.rows, at.value) : 0));
  const nods = body?.nods;
  const sag = body?.sag;
  const squeezeX = body?.squeezeX;
  const squeezeY = body?.squeezeY;
  useAnimatedReaction(
    () => shape.value,
    (next) => {
      if (!sag || !squeezeX || !squeezeY) return;
      sag.value = next.sag;
      squeezeX.value = next.squeezeX;
      squeezeY.value = next.squeezeY;
    },
  );
  // A menu taken off the screen while it holds on must let go of its control.
  useEffect(
    () => () => {
      if (sag) sag.value = 0;
      if (squeezeX) squeezeX.value = 1;
      if (squeezeY) squeezeY.value = 1;
    },
    [],
  );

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
        const y = finger.y - top + scrolled.value;
        // Rows scrolled out of the menu still have a place, past its ends.
        const inside = finger.x >= position.left && finger.x <= position.left + WIDTH && finger.y >= top && finger.y <= top + tall.value;
        const at = dragged.value && inside && rising.value > 0 ? spots.value.findIndex((row) => !row.off && y >= row.y && y < row.y + row.height) : -1;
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
  const box = useAnimatedStyle(() => ({
    transform: [
      { translateX: pullX.value },
      { translateY: pullY.value },
      { scaleX: 1 + 0.01 * held.value + 0.002 * Math.abs(pullX.value) - 0.001 * Math.abs(pullY.value) },
      { scaleY: 1 + 0.01 * held.value + 0.002 * Math.abs(pullY.value) - 0.001 * Math.abs(pullX.value) },
    ],
  }));
  // Laid out once, where the menu ends up: only the glass behind it moves.
  const content = useAnimatedStyle(() => ({ opacity: rising.value > 0 ? left.value : 0 }));
  const arriving = useMemo(() => ({ rows: rising, upwards }), [upwards]);

  return (
    <OnStage value={onStage}>
      {open ? <Pressable accessibilityLabel="Close" style={popoverStyles.outside} onPress={onClose} /> : null}
      {/* It keeps its size and place while the glass moves inside it: what lies behind is then blurred once, not in every frame. */}
      <Animated.View style={[popoverStyles.panel, { left: place.x, top, height: Math.max(1, heightNow) }, box]} pointerEvents={open ? "box-none" : "none"}>
        {measured ? <SwellGlass dark={onStage} shape={shape} from={from} place={place} choice={choice} style={StyleSheet.absoluteFill} /> : null}
        <GestureDetector gesture={touch}>
          <Animated.View
            collapsable={false}
            style={[popoverStyles.content, content]}
            onLayout={(event) => {
              tall.value = event.nativeEvent.layout.height;
              setHeightNow(event.nativeEvent.layout.height);
              if (!measured) setHeight(event.nativeEvent.layout.height);
            }}
          >
            <ChoiceLight value={choose}>
              <InMenu value={menuRows}>
                <Arriving value={arriving}>
                  <Animated.View style={turn}>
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
                  </Animated.View>
                </Arriving>
              </InMenu>
            </ChoiceLight>
          </Animated.View>
        </GestureDetector>
      </Animated.View>
    </OnStage>
  );
}

const popoverStyles = StyleSheet.create({
  panel: { position: "absolute", width: WIDTH },
  // Barely there: a gesture reaches past a view with no background, to the photo or the grid under it.
  outside: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.004)" },
  // Clips what scrolls, not the glass's shadow.
  content: { position: "absolute", left: 0, top: 0, width: WIDTH, borderRadius: POPOVER_RADIUS, overflow: "hidden" },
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
const DIALOG_FADE = { ...BASE, reduceMotion: ReduceMotion.System };
const DIALOG_OUT = { ...EXIT, reduceMotion: ReduceMotion.System };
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
      // Material's dialog fades in while it springs to its size.
      if (open) {
        scale.value = 0.9;
        scale.value = withSpring(1, M3.enter);
        shown.value = withSpring(1, M3.appear);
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
 * Material's menu next to the control that opened it, springing out of the corner by that control and fading in, then fading
 * out quicker when it closes. Each group is a piece of its own, with a small gap between them.
 */
function MaterialMenu({ open, onClose, onStage, page, children }: PopoverProps) {
  const { present, shown, gone } = usePresence(open, children);
  const opening = useOpening(open);
  if (!present) return null;
  return (
    <Portal>
      <MaterialPopup key={opening} open={open} onClose={onClose} onStage={onStage} page={page} onGone={gone}>
        {shown}
      </MaterialPopup>
    </Portal>
  );
}

function MaterialPopup({ open, onClose, onGone, onStage = false, page, children }: PopoverProps & { onGone: () => void }) {
  const turn = usePageTurn(open, page);
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { still } = useLook();
  const m = useOverlayScheme(onStage);
  const [anchor] = useState(lastAnchor);
  const [height, setHeight] = useState<number>();
  const measured = height !== undefined;
  const shown = useSharedValue(0);
  const size = useSharedValue(0);
  useBackLayer(open, onClose);
  useEffect(() => {
    if (open) {
      if (!measured) return;
      shown.value = still ? 1 : withSpring(1, M3.appear);
      size.value = still ? 1 : withSpring(1, M3.enter);
      return;
    }
    shown.value = withTiming(0, still ? { duration: 0 } : M3.exit, (done) => {
      "worklet";
      if (done) scheduleOnRN(onGone);
    });
  }, [open, measured]);
  const { maxHeight, origin, ...position } = placeMenu(anchor, screen, insets, MATERIAL_MENU_WIDTH, height);
  const grow = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scale: 0.9 + 0.1 * size.value }] }));
  const groups = groupRows(children);
  return (
    <OnStage value={onStage}>
      {open ? <Pressable accessibilityLabel="Close" style={popoverStyles.outside} onPress={onClose} /> : null}
      <Animated.View
        style={[materialMenuStyles.panel, position, { transformOrigin: origin }, grow]}
        pointerEvents={open ? "auto" : "none"}
        onLayout={(event) => {
          if (!measured) setHeight(event.nativeEvent.layout.height);
        }}
      >
        {/* Clips what scrolls, not the shadow. */}
        {/* The gaps have a colour of their own, or slivers of the page's words show through them. */}
        <View style={[materialMenuStyles.clip, { backgroundColor: m.surfaceContainerHighest }]}>
          <InMaterialMenu value>
            <Animated.View style={turn}>
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={{ maxHeight }} contentContainerStyle={materialMenuStyles.groups}>
              {groups.map((group, index) => (
                <View key={group.heading?.key ?? index} style={[materialMenuStyles.group, { backgroundColor: m.surfaceContainerLow }, cornerStyle(rowCorners(index, groups.length, 16, 8))]}>
                  {group.heading}
                  {group.rows}
                </View>
              ))}
            </ScrollView>
            </Animated.View>
          </InMaterialMenu>
        </View>
      </Animated.View>
    </OnStage>
  );
}

const materialMenuStyles = StyleSheet.create({
  panel: { position: "absolute", width: MATERIAL_MENU_WIDTH, borderRadius: 16, boxShadow: MATERIAL_MENU_SHADOW },
  clip: { borderRadius: 16, overflow: "hidden" },
  groups: { gap: PIECE_GAP },
  group: { padding: 4, gap: PIECE_GAP },
});

/** A glass menu's groups, with a line between them. The rows stay side by side, for a dragged finger to find. */
function MenuGroups({ children }: { children: ReactNode }) {
  const colors = useColors();
  const upwards = use(Arriving)?.upwards ?? false;
  const groups = groupRows(children);
  const count = groups.reduce((sum, { heading, rows }) => sum + rows.length + (heading ? 1 : 0), 0);
  let place = 0;
  // The glass reaches the rows by the control first, which are the last ones of a menu above it.
  const inTurn = (node: ReactElement, key: Key) => (
    <RowTurn key={key} value={upwards ? count - 1 - place++ : place++}>
      {node}
    </RowTurn>
  );
  return groups.map((group, index) => (
    <Fragment key={group.heading?.key ?? index}>
      {index > 0 ? (
        <RowTurn value={upwards ? count - 1 - place : place}>
          <Arrive style={[sheetStyles.menuSeparator, { backgroundColor: withAlpha(colors.ink, 0.15) }]}>{null}</Arrive>
        </RowTurn>
      ) : null}
      {group.heading ? inTurn(group.heading, "heading") : null}
      {group.rows.map((row, at) => inTurn(row, row.key ?? at))}
    </Fragment>
  ));
}

/** A list of choices: a sheet from the bottom in Classic, a menu out of its button in Liquid Glass and Material. */
export function Menu({ open, onClose, onStage, page, children }: PopoverProps) {
  const { glass, material } = useLook();
  const turn = usePageTurn(open, page);
  if (material) {
    return (
      <MaterialMenu open={open} onClose={onClose} onStage={onStage} page={page}>
        {children}
      </MaterialMenu>
    );
  }
  if (glass) {
    return (
      <Popover open={open} onClose={onClose} onStage={onStage} page={page}>
        <MenuGroups>{children}</MenuGroups>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onClose={onClose} onStage={onStage}>
      <Animated.View style={turn}>
        <SheetGroups>{children}</SheetGroups>
      </Animated.View>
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
      triggerHaptic("stop");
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
