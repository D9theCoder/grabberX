import { createContext, use, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import { InAnchor, rememberAnchor } from "./anchor";
import { Glass, InGlass, useRealGlass } from "./glass";
import { useLook } from "./look";
import { PressScale } from "./motion";
import { Text } from "./text";
import { radius, TOUCH, type, useColors, useShape } from "./theme";

/** Set inside a floating toolbar, where buttons are drawn in the text color and not the accent. */
export const InToolbar = createContext(false);

/** A button on a body of glass, which answers the press for it: on its own it neither shrinks nor dims. */
export function GlassItem({ to, dim, progress, ...props }: ComponentProps<typeof PressScale>) {
  const { glass } = useLook();
  const real = useRealGlass();
  return glass && real ? <Pressable {...props} /> : <PressScale to={to} dim={dim} progress={progress} {...props} />;
}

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
  const body = use(InAnchor);
  const button = useRef<ViewInstance>(null);
  const Item = toolbar ? GlassItem : PressScale;
  return (
    <Item
      ref={button}
      to={1}
      dim={0.5}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        rememberAnchor(button.current, body);
        onPress();
      }}
      style={[styles.textButton, style]}
    >
      {icon}
      {label ? <Text style={[type.body, { color: disabled ? colors.ink3 : toolbar ? colors.ink : colors.accent }]}>{label}</Text> : null}
    </Item>
  );
}

interface ButtonProps {
  label: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

function FilledButton({ label, onPress, busy, disabled, style, fill, ink, tint }: ButtonProps & { fill: string; ink: string; tint?: string }) {
  const shape = useShape();
  const button = useRef<ViewInstance>(null);
  const off = busy || disabled;
  const { glass } = useLook();
  const inGlass = use(InGlass);
  const real = useRealGlass();
  const { paper } = useColors();
  if (glass && real && !inGlass) {
    // GlassButton: tinted glass on a page; the glass swells, lights and follows the finger instead of shrinking.
    return (
      <Glass control inert={off} dim={disabled ? styles.off.opacity : 1} radius={shape.button} tint={tint ? { color: tint, strength: 1 } : undefined} ground={paper} style={[styles.glassButton, style]}>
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
          style={styles.glassPress}
        >
          {busy ? (
            <ActivityIndicator color={ink} />
          ) : (
            <Text numberOfLines={1} style={[type.body, styles.buttonLabel, { color: ink }]}>
              {label}
            </Text>
          )}
        </Pressable>
      </Glass>
    );
  }
  return (
    <PressScale
      ref={button}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={() => {
        rememberAnchor(button.current);
        onPress();
      }}
      style={[styles.button, { backgroundColor: fill, borderRadius: shape.button }, disabled && styles.off, style]}
    >
      {busy ? (
        <ActivityIndicator color={ink} />
      ) : (
        <Text numberOfLines={1} style={[type.body, styles.buttonLabel, { color: ink }]}>
          {label}
        </Text>
      )}
    </PressScale>
  );
}

export function PrimaryButton(props: ButtonProps) {
  const colors = useColors();
  return <FilledButton {...props} fill={colors.accent} ink={colors.onAccent} tint={colors.accent} />;
}

/** `plain` draws the words in the text color, as the way out of a question does. */
export function SecondaryButton({ danger, plain, ...props }: ButtonProps & { danger?: boolean; plain?: boolean }) {
  const colors = useColors();
  return <FilledButton {...props} fill={colors.fill} ink={danger ? colors.danger : plain ? colors.ink : colors.accent} />;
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
  // The action keeps the widest it has been, so "Try again" turning into "Trying…" moves nothing.
  const [widest, setWidest] = useState(0);
  return (
    <View accessibilityRole="alert" style={[styles.notice, { borderRadius: shape.field }, !bare && { backgroundColor: colors.sunken }]}>
      <Text style={[type.small, styles.noticeText, { color: danger ? colors.danger : colors.ink2 }]}>{text}</Text>
      {action && onAction ? (
        <View style={{ minWidth: widest }} onLayout={(event) => setWidest(Math.max(widest, event.nativeEvent.layout.width))}>
          <TextButton label={action} onPress={onAction} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  textButton: { minHeight: TOUCH, minWidth: TOUCH, flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 12, gap: 2 },
  off: { opacity: 0.4 },
  button: { minHeight: 48, borderRadius: radius.large, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  glassButton: { minHeight: 48 },
  glassPress: { flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  buttonLabel: { fontWeight: "600" },
  notice: { flexDirection: "row", alignItems: "center", paddingLeft: 14, paddingRight: 6, minHeight: TOUCH + 8 },
  noticeText: { flex: 1, paddingVertical: 10, paddingRight: 8 },
});
