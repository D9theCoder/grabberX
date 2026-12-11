import { Children, Fragment, isValidElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { rubberBand } from "@/lib/motion-core";
import { titleCase } from "../core/look";
import { PrimaryButton, SecondaryButton } from "./controls";
import { Glass } from "./glass";
import { CheckIcon } from "./icons";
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
        <View collapsable={false} style={styles.handle}>
          <View style={[styles.grabber, { backgroundColor: colors.fill }]} />
        </View>
      </GestureDetector>
      <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={{ paddingBottom: glass ? space.medium : Math.max(space.screen, insets.bottom) }}>
        {children}
      </ScrollView>
    </>
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? "box-none" : "none"}>
      {scrim ? (
        <Animated.View style={[StyleSheet.absoluteFill, styles.dim, shade]}>
          <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
      ) : null}
      <KeyboardAvoidingView behavior="padding" style={[StyleSheet.absoluteFill, styles.bottom]} pointerEvents="box-none">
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
            <Glass surface radius={SHEET_RADIUS} style={[styles.floating, { marginBottom: FLOAT_GAP + insets.bottom }]}>
              {/* Clips what scrolls, not the glass's shadow. */}
              <View style={styles.clipped}>{content}</View>
            </Glass>
          ) : (
            <View style={[styles.panel, { backgroundColor: colors.paper, borderColor: colors.line }]}>{content}</View>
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
    <Text style={[type.small, glass ? styles.glassHeading : styles.heading, { color: colors.ink2 }]} numberOfLines={1}>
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
    <View style={styles.groups}>
      {groups
        .filter((group) => group.rows.length > 0)
        .map((group, index) => (
          <View key={group.heading?.key ?? index}>
            {group.heading}
            <View style={[styles.group, { backgroundColor: colors.sunken }]}>
              {group.rows.map((row, at) => (
                <View key={row.key ?? at} style={at > 0 && [styles.divider, { borderTopColor: colors.line }]}>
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
  icon,
}: {
  label: string;
  onPress: () => void;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  hint?: string | null;
  /** Shown in Liquid Glass menus. */
  icon?: (color: string) => ReactNode;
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
      style={({ pressed }) => [styles.row, glass && [styles.glassRow, { borderRadius: shape.input }], pressed && { backgroundColor: colors.fill }]}
    >
      {glass && icon ? <View style={styles.icon}>{icon(color)}</View> : null}
      <View style={styles.fill}>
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
    <View style={styles.prompt}>
      <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
        {title}
      </Text>
      <View style={styles.field}>
        <Text style={[type.small, { color: colors.ink2 }]}>{label}</Text>
        <TextInput
          accessibilityLabel={label}
          defaultValue={initial}
          onChangeText={setValue}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          onSubmitEditing={submit}
          style={[type.body, styles.input, { backgroundColor: colors.sunken, color: colors.ink, borderRadius: shape.button }]}
        />
        {hint ? <Text style={[type.small, { color: colors.ink2 }]}>{hint}</Text> : null}
      </View>
      <View style={styles.buttons}>
        <SecondaryButton plain label="Cancel" onPress={onClose} style={styles.fill} />
        <PrimaryButton label={action} onPress={submit} disabled={!ready} style={styles.fill} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
