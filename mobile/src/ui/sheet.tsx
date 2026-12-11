import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { GestureDetector, GestureHandlerRootView, usePanGesture } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { titleCase } from "../core/look";
import { PrimaryButton, SecondaryButton } from "./controls";
import { CheckIcon } from "./icons";
import { useLook } from "./look";
import { radius, space, TOUCH, type, useColors, useShape } from "./theme";

interface SheetProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** A menu or panel from the bottom edge. Back and a tap outside close it. */
export function Sheet(props: SheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { open, onClose, children } = props;
  if (useLook().glass) return <FloatingSheet {...props} />;
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        <Pressable accessibilityLabel="Close" style={styles.scrim} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: colors.paper, paddingBottom: insets.bottom + space.small, marginTop: -radius.large }]}>
          <ScrollView bounces={false} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const SHEET_RADIUS = 38;
const FLOAT_GAP = 8;
const DRAG = 40;

/**
 * Liquid Glass: at half height the sheet floats clear of the screen's edges and lets a little show through. Pulled
 * up by its handle it fills the screen, edge to edge and opaque. Pulled down it goes back, then closes.
 */
function FloatingSheet({ open, onClose, children }: SheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { still, solid } = useLook();
  const [full, setFull] = useState(false);
  const grown = useSharedValue(0);
  const fullHeight = height - insets.top - FLOAT_GAP;

  useEffect(() => {
    if (!open) {
      setFull(false);
      grown.value = 0;
    }
  }, [open, grown]);

  function resize(next: boolean) {
    setFull(next);
    grown.value = still ? Number(next) : withTiming(Number(next), { duration: 250 });
  }

  const drag = usePanGesture({
    runOnJS: true,
    onDeactivate: (event) => {
      if (event.translationY < -DRAG) resize(true);
      else if (event.translationY > DRAG) {
        if (full) resize(false);
        else onClose();
      }
    },
  });

  const frame = useAnimatedStyle(() => {
    const gap = FLOAT_GAP * (1 - grown.value);
    const bottom = SHEET_RADIUS * (1 - grown.value);
    return {
      marginHorizontal: gap,
      marginBottom: gap === 0 ? 0 : gap + insets.bottom * (1 - grown.value),
      borderBottomLeftRadius: bottom,
      borderBottomRightRadius: bottom,
      minHeight: interpolate(grown.value, [0, 1], [0, fullHeight]),
    };
  });
  const see = useAnimatedStyle(() => ({ opacity: solid ? 1 : 0.94 + 0.06 * grown.value }));

  return (
    <Modal visible={open} transparent animationType={still ? "none" : "fade"} onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <GestureHandlerRootView style={styles.fill}>
        <KeyboardAvoidingView behavior="padding" style={[styles.fill, styles.bottom]}>
          <Pressable accessibilityLabel="Close" style={[StyleSheet.absoluteFill, styles.dim]} onPress={onClose} />
          <Animated.View style={[styles.floating, { maxHeight: full ? fullHeight : height * 0.75 }, frame]}>
            <Animated.View style={[StyleSheet.absoluteFill, styles.glassFill, { backgroundColor: colors.paper, borderColor: colors.line }, see]} />
            <GestureDetector gesture={drag}>
              <View collapsable={false}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={full ? "Make the panel smaller" : "Make the panel full height"}
                  onPress={() => resize(!full)}
                  style={styles.handle}
                >
                  <View style={[styles.grabber, { backgroundColor: colors.ink3 }]} />
                </Pressable>
              </View>
            </GestureDetector>
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: full ? insets.bottom + space.small : space.medium }}>
              {children}
            </ScrollView>
          </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

export function SheetHeading({ children }: { children: string }) {
  const colors = useColors();
  const { glass } = useLook();
  return (
    <Text style={[type.small, styles.heading, glass && styles.glassHeading, { color: colors.ink2 }]} numberOfLines={1}>
      {glass ? titleCase(children) : children}
    </Text>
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
  last,
  icon,
}: {
  label: string;
  onPress: () => void;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  hint?: string | null;
  last?: boolean;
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
      style={({ pressed }) => [
        styles.row,
        glass ? [styles.glassRow, { borderRadius: shape.input }] : { borderBottomColor: last ? "transparent" : colors.line },
        pressed && { backgroundColor: colors.fill },
      ]}
    >
      {glass && icon ? <View style={styles.icon}>{icon(color)}</View> : null}
      <View style={styles.fill}>
        <Text style={[type.body, { color }]}>{label}</Text>
        {hint ? <Text style={[type.small, { color: colors.ink2 }]}>{hint}</Text> : null}
      </View>
      {checked ? <CheckIcon color={colors.accent} size={20} /> : null}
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
  const colors = useColors();
  const shape = useShape();
  const [value, setValue] = useState(initial);
  useEffect(() => {
    if (open) setValue(initial);
  }, [open, initial]);
  const trimmed = value.trim();
  const ready = trimmed !== "" && trimmed !== initial;
  const submit = () => {
    if (!ready) return;
    onSubmit(trimmed);
    onClose();
  };
  return (
    <Sheet open={open} onClose={onClose}>
      <View style={styles.prompt}>
        <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
          {title}
        </Text>
        <View style={styles.field}>
          <Text style={[type.small, { color: colors.ink2 }]}>{label}</Text>
          <TextInput
            accessibilityLabel={label}
            value={value}
            onChangeText={setValue}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            onSubmitEditing={submit}
            style={[type.body, styles.input, { backgroundColor: colors.sunken, color: colors.ink, borderRadius: shape.field }]}
          />
          {hint ? <Text style={[type.small, { color: colors.ink2 }]}>{hint}</Text> : null}
        </View>
        <View style={styles.buttons}>
          <SecondaryButton label="Cancel" onPress={onClose} style={styles.fill} />
          <PrimaryButton label={action} onPress={submit} disabled={!ready} style={styles.fill} />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.25)" },
  sheet: { borderTopLeftRadius: radius.large, borderTopRightRadius: radius.large, paddingTop: space.tight, maxHeight: "85%" },
  bottom: { justifyContent: "flex-end" },
  dim: { backgroundColor: "rgba(0,0,0,0.25)" },
  floating: { borderTopLeftRadius: SHEET_RADIUS, borderTopRightRadius: SHEET_RADIUS, overflow: "hidden" },
  glassFill: { borderWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: SHEET_RADIUS, borderTopRightRadius: SHEET_RADIUS },
  handle: { height: 24, alignItems: "center", justifyContent: "center" },
  grabber: { width: 36, height: 5, borderRadius: 3 },
  heading: { paddingHorizontal: space.section, paddingTop: 14, paddingBottom: space.tight },
  glassHeading: { fontWeight: "600" },
  row: { minHeight: TOUCH + 4, flexDirection: "row", alignItems: "center", paddingHorizontal: space.section, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  glassRow: { marginHorizontal: space.small, paddingHorizontal: space.medium, gap: space.medium, borderBottomWidth: 0 },
  icon: { width: 24, alignItems: "center" },
  prompt: { paddingHorizontal: space.screen, paddingTop: space.medium, paddingBottom: space.small, gap: space.screen },
  field: { gap: 6 },
  input: { minHeight: 48, paddingHorizontal: 14 },
  buttons: { flexDirection: "row", gap: space.small },
});
