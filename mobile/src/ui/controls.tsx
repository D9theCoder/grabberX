import { createContext, use, useRef } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import { rememberAnchor } from "./anchor";
import { radius, TOUCH, type, useColors, useShape } from "./theme";

/** Set inside a floating toolbar, where buttons are drawn in the text color and not the accent. */
export const InToolbar = createContext(false);

export function TextButton({
  label,
  onPress,
  icon,
  disabled,
  accessibilityLabel,
  style,
}: {
  label?: string;
  onPress: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  const toolbar = use(InToolbar);
  const button = useRef<ViewInstance>(null);
  return (
    <Pressable
      ref={button}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        rememberAnchor(button.current);
        onPress();
      }}
      style={({ pressed }) => [styles.textButton, pressed && styles.pressed, style]}
    >
      {icon}
      {label ? <Text style={[type.body, { color: disabled ? colors.ink3 : toolbar ? colors.ink : colors.accent }]}>{label}</Text> : null}
    </Pressable>
  );
}

interface ButtonProps {
  label: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

function FilledButton({ label, onPress, busy, disabled, style, fill, ink }: ButtonProps & { fill: string; ink: string }) {
  const shape = useShape();
  const button = useRef<ViewInstance>(null);
  const off = busy || disabled;
  return (
    <Pressable
      ref={button}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={() => {
        rememberAnchor(button.current);
        onPress();
      }}
      style={({ pressed }) => [styles.button, { backgroundColor: fill, borderRadius: shape.button }, disabled && styles.off, pressed && styles.pressed, style]}
    >
      {busy ? (
        <ActivityIndicator color={ink} />
      ) : (
        <Text numberOfLines={1} style={[type.body, styles.buttonLabel, { color: ink }]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function PrimaryButton(props: ButtonProps) {
  const colors = useColors();
  return <FilledButton {...props} fill={colors.accent} ink={colors.onAccent} />;
}

export function SecondaryButton({ danger, ...props }: ButtonProps & { danger?: boolean }) {
  const colors = useColors();
  return <FilledButton {...props} fill={colors.fill} ink={danger ? colors.danger : colors.accent} />;
}

/** A quiet box for something the user should know, with one action at most. `bare` leaves out the box. */
export function Notice({
  text,
  action,
  onAction,
  danger,
  bare,
}: {
  text: string;
  action?: string;
  onAction?: () => void;
  danger?: boolean;
  bare?: boolean;
}) {
  const colors = useColors();
  const shape = useShape();
  return (
    <View accessibilityRole="alert" style={[styles.notice, { borderRadius: shape.field }, !bare && { backgroundColor: colors.sunken }]}>
      <Text style={[type.small, styles.noticeText, { color: danger ? colors.danger : colors.ink2 }]}>{text}</Text>
      {action && onAction ? <TextButton label={action} onPress={onAction} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  textButton: { minHeight: TOUCH, minWidth: TOUCH, flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 12, gap: 2 },
  pressed: { opacity: 0.5 },
  off: { opacity: 0.4 },
  button: { minHeight: 50, borderRadius: radius.large, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  buttonLabel: { fontWeight: "600" },
  notice: { flexDirection: "row", alignItems: "center", paddingLeft: 14, paddingRight: 6, minHeight: TOUCH + 8 },
  noticeText: { flex: 1, paddingVertical: 10, paddingRight: 8 },
});
