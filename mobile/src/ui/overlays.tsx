import { rubberBand } from "@/lib/motion-core";
import { Children, Fragment, isValidElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { titleCase, placeMenu } from "../core/look";
import { lastAnchor } from "./anchor";
import { PrimaryButton, SecondaryButton } from "./controls";
import { Glass } from "./glass";
import { CheckIcon } from "./icons";
import type { IconProps } from "./icons";
import { useLook } from "./look";
import { BASE, EASE_OUT, FAST, SPRING } from "./motion";
import { Portal, useBackLayer } from "./portal";
import { Text, TextInput } from "./text";
import { radius, space, type, useColors, useShape } from "./theme";

const DISMISS_DISTANCE = 90;
const DISMISS_VELOCITY = 500;
const SHEET_RADIUS = 38;
const FLOAT_GAP = 8;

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
}

/**
 * A panel that rises from the bottom edge on a spring and slides back down to close: when `open` turns false, on a
 * tap outside, on Back, or when dragged down by its handle.
 */
export function Sheet({ open, children, ...props }: SheetProps) {
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    if (open) setPresent(true);
  }, [open]);
  // What it showed stays while it slides away, though the screen may have let it go already.
  const shown = useRef(children);
  if (open) shown.current = children;
  if (!present) return null;
  const panel = (
    <Panel {...props} open={open} onGone={() => setPresent(false)}>
      {shown.current}
    </Panel>
  );
  return props.inline ? panel : <Portal>{panel}</Portal>;
}

function Panel({ open, onClose, onGone, scrim = true, onHeight, inline, children }: SheetProps & { onGone: () => void }) {
  const colors = useColors();
  const safe = useSafeAreaInsets();
  const insets = inline ? { ...safe, bottom: 0 } : safe;
  const { glass } = useLook();
  const screen = useWindowDimensions().height;
  const size = useSharedValue(screen);
  const offset = useSharedValue(screen);
  const dim = useSharedValue(0);
  const risen = useRef(false);

  useBackLayer(open, onClose);

  useEffect(() => {
    if (open) {
      if (!risen.current) return;
      offset.value = withSpring(0, SPRING.sheet);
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
      if (!event.canceled && (event.translationY > DISMISS_DISTANCE || (event.translationY > 20 && event.velocityY > DISMISS_VELOCITY))) {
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
        <View collapsable={false} style={sheetStyles.handle}>
          <View style={[sheetStyles.grabber, { backgroundColor: colors.fill }]} />
        </View>
      </GestureDetector>
      <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={sheetStyles.scroll} contentContainerStyle={{ paddingBottom: glass ? space.medium : Math.max(space.screen, insets.bottom) }}>
        {children}
      </ScrollView>
    </>
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? "box-none" : "none"}>
      {scrim ? (
        <Animated.View style={[StyleSheet.absoluteFill, sheetStyles.dim, shade]}>
          <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
      ) : null}
      <KeyboardAvoidingView behavior="padding" style={[StyleSheet.absoluteFill, sheetStyles.bottom]} pointerEvents="box-none">
        <Animated.View
          style={[{ maxHeight: screen * 0.75 }, slide]}
          onLayout={(event) => {
            const height = event.nativeEvent.layout.height;
            size.value = height;
            onHeight?.(height);
            if (risen.current) return;
            risen.current = true;
            offset.value = height;
            offset.value = withSpring(0, SPRING.sheet);
            dim.value = withTiming(1, BASE);
          }}
        >
          {glass ? (
            <Glass surface radius={SHEET_RADIUS} style={[sheetStyles.floating, { marginBottom: FLOAT_GAP + insets.bottom }]}>
              {/* Clips what scrolls, not the glass's shadow. */}
              <View style={sheetStyles.clipped}>{content}</View>
            </Glass>
          ) : (
            <View style={[sheetStyles.panel, { backgroundColor: colors.paper, borderColor: colors.line }]}>{content}</View>
          )}
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  );
}

export function SheetHeading({ children }: { children: string }) {
  const colors = useColors();
  const { glass } = useLook();
  return (
    <Text style={[type.small, glass ? sheetStyles.glassHeading : sheetStyles.heading, { color: colors.ink2 }]} numberOfLines={1}>
      {glass ? titleCase(children) : children}
    </Text>
  );
}

/** Rows under each heading, drawn as one rounded group the way the PC's phone menu draws them. */
export function SheetGroups({ children }: { children: ReactNode }) {
  const colors = useColors();
  const { glass } = useLook();
  if (glass) return <>{children}</>;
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
  return (
    <View style={sheetStyles.groups}>
      {groups
        .filter((group) => group.rows.length > 0)
        .map((group, index) => (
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
  /** Shown in Liquid Glass menus. */
  icon?: ComponentType<IconProps>;
}) {
  const colors = useColors();
  const { glass } = useLook();
  const shape = useShape();
  const color = disabled ? colors.ink3 : danger ? colors.danger : colors.ink;
  return (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : "radio"}
      accessibilityState={checked === undefined ? { disabled } : { checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [sheetStyles.row, glass && [sheetStyles.glassRow, { borderRadius: shape.input }], pressed && { backgroundColor: colors.fill }]}
    >
      {glass && Icon ? (
        <View style={sheetStyles.icon}>
          <Icon color={color} size={20} />
        </View>
      ) : null}
      <View style={sheetStyles.fill}>
        <Text style={[type.body, { color }]}>{label}</Text>
        {hint ? <Text style={[type.small, { color: colors.ink2 }]}>{hint}</Text> : null}
      </View>
      {checked ? <CheckIcon color={colors.accent} size={18} /> : null}
    </Pressable>
  );
}

/** A sheet with one text field, e.g. a folder's new name. Saving an unchanged or empty value is off. */
export function PromptSheet({
  open,
  onClose,
  title,
  label,
  initial,
  action,
  hint,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  label: string;
  initial: string;
  action: string;
  hint?: string;
  onSubmit: (value: string) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose}>
      <Prompt {...{ onClose, title, label, initial, action, hint, onSubmit }} />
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
}: {
  onClose: () => void;
  title: string;
  label: string;
  initial: string;
  action: string;
  hint?: string;
  onSubmit: (value: string) => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  const ready = trimmed !== "" && trimmed !== initial;
  const submit = () => {
    if (!ready) return;
    onSubmit(trimmed);
    onClose();
  };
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
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          onSubmitEditing={submit}
          style={[type.body, sheetStyles.input, { backgroundColor: colors.sunken, color: colors.ink, borderRadius: shape.button }]}
        />
        {hint ? <Text style={[type.small, { color: colors.ink2 }]}>{hint}</Text> : null}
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
  dim: { backgroundColor: "rgba(14,14,14,0.4)" },
  panel: {
    flexShrink: 1,
    borderTopLeftRadius: radius.large,
    borderTopRightRadius: radius.large,
    borderTopWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 -10px 30px rgba(0,0,0,0.14)",
  },
  floating: { flexShrink: 1, marginHorizontal: FLOAT_GAP },
  clipped: { flexShrink: 1, borderRadius: SHEET_RADIUS, overflow: "hidden" },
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
  prompt: { paddingHorizontal: space.screen, paddingTop: space.tight, gap: space.screen },
  field: { gap: 6 },
  input: { minHeight: 48, paddingHorizontal: 14 },
  buttons: { flexDirection: "row", gap: space.small },
});

const WIDTH = 272;
const POPOVER_RADIUS = 28;

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** A glass panel that grows out of the control that opened it, and shrinks back into it. */
export function Popover({ open, children, onClose }: PopoverProps) {
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    if (open) setPresent(true);
  }, [open]);
  const shown = useRef(children);
  if (open) shown.current = children;
  if (!present) return null;
  return (
    <Portal>
      <Bubble open={open} onClose={onClose} onGone={() => setPresent(false)}>
        {shown.current}
      </Bubble>
    </Portal>
  );
}

function Bubble({ open, onClose, onGone, children }: PopoverProps & { onGone: () => void }) {
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [anchor] = useState(lastAnchor);
  const grown = useSharedValue(0);
  useBackLayer(open, onClose);

  useEffect(() => {
    if (open) {
      grown.value = withSpring(1, SPRING.menu);
      return;
    }
    grown.value = withTiming(0, { duration: 140 }, (done) => {
      "worklet";
      if (done) scheduleOnRN(onGone);
    });
  }, [open]);

  const growing = useAnimatedStyle(() => ({ opacity: Math.min(1, grown.value * 2), transform: [{ scale: 0.4 + 0.6 * grown.value }] }));
  const { origin, maxHeight, ...position } = placeMenu(anchor, screen, insets, WIDTH);

  return (
    <>
      {open ? <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} /> : null}
      <Animated.View style={[popoverStyles.panel, position, { transformOrigin: origin }, growing]} pointerEvents={open ? "auto" : "none"}>
        <Glass surface radius={POPOVER_RADIUS}>
          {/* Clips what scrolls, not the glass's shadow. */}
          <View style={popoverStyles.clip}>
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={{ maxHeight }} contentContainerStyle={popoverStyles.content}>
              {children}
            </ScrollView>
          </View>
        </Glass>
      </Animated.View>
    </>
  );
}

const popoverStyles = StyleSheet.create({
  panel: { position: "absolute", width: WIDTH },
  clip: { borderRadius: POPOVER_RADIUS, overflow: "hidden" },
  content: { paddingVertical: 8 },
});

/** A list of choices: a sheet from the bottom in Classic, a menu out of its button in Liquid Glass. */
export function Menu({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const { glass } = useLook();
  if (glass) {
    return (
      <Popover open={open} onClose={onClose}>
        {children}
      </Popover>
    );
  }
  return (
    <Sheet open={open} onClose={onClose}>
      <SheetGroups>{children}</SheetGroups>
    </Sheet>
  );
}

interface Question {
  title: string;
  body: string;
  action: string;
  onConfirm: () => void;
}

let ask: ((question: Question) => void) | null = null;

/** Asks before something that can't be undone. */
export function confirm(question: Question) {
  ask?.(question);
}

/** Classic asks from a bottom sheet, as the PC's phone pages do; Liquid Glass from the control that was pressed. */
export function ConfirmHost() {
  const { glass } = useLook();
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
  const confirmed = () => {
    close();
    question?.onConfirm();
  };
  const words = (
    <View style={confirmStyles.words}>
      <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
        {question?.title}
      </Text>
      <Text style={[glass ? type.small : type.body, { color: colors.ink2 }]}>{question?.body}</Text>
    </View>
  );

  if (glass) {
    return (
      <Popover open={open} onClose={close}>
        <View style={confirmStyles.popover}>
          {words}
          <SecondaryButton danger label={question?.action ?? ""} onPress={confirmed} />
          <SecondaryButton plain label="Cancel" onPress={close} />
        </View>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onClose={close}>
      <View style={confirmStyles.sheet}>
        {words}
        <View style={confirmStyles.buttons}>
          <SecondaryButton plain label="Cancel" onPress={close} style={confirmStyles.fill} />
          <SecondaryButton danger label={question?.action ?? ""} onPress={confirmed} style={confirmStyles.fill} />
        </View>
      </View>
    </Sheet>
  );
}

const confirmStyles = StyleSheet.create({
  fill: { flex: 1 },
  words: { gap: space.tight },
  popover: { paddingHorizontal: space.screen, paddingVertical: space.small, gap: space.small },
  sheet: { paddingHorizontal: space.screen, paddingTop: space.tight, gap: space.screen },
  buttons: { flexDirection: "row", gap: space.small },
});
