import { cloneElement, createContext, isValidElement, use, useCallback, useMemo, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { withAlpha } from "../core/material-color";
import { InAnchor, rememberAnchor } from "./anchor";
import { Glass, InGlass, useRealGlass } from "./glass";
import type { IconProps } from "./icons";
import { useLook } from "./look";
import { offButton, ripple } from "./material";
import { menuFinger, tick } from "./menu-finger";
import { PressScale } from "./motion";
import { Text } from "./text";
import { radius, TOUCH, type, useColors, useMaterial, useShape } from "./theme";

const HOLD_MS = 220;

/** Set inside a floating toolbar, where buttons are drawn in the text color and not the accent. */
export const InToolbar = createContext(false);

/** The PC's toolbar draws a 16 px icon on 40 px of glass. This is that on 44 dp, with a little more for arm's length. */
const TOOL_ICON = 20;

/** A button on a body of glass, which answers the press for it: on its own it neither shrinks nor dims. */
export function GlassItem({ to, dim, progress, ...props }: ComponentProps<typeof PressScale>) {
  const { glass } = useLook();
  const real = useRealGlass();
  return glass && real ? <Pressable {...props} /> : <PressScale to={to} dim={dim} progress={progress} {...props} />;
}

/**
 * A button that opens a menu: held, it opens it under the finger, which drags to a row and lets go to choose it, as
 * iOS menus work. A tap opens it as any button does.
 */
export function HoldMenu({ onOpen, children }: { onOpen: () => void; children: ReactNode }) {
  const { glass } = useLook();
  if (!glass) return children;
  return <GlassHoldMenu onOpen={onOpen}>{children}</GlassHoldMenu>;
}

function GlassHoldMenu({ onOpen, children }: { onOpen: () => void; children: ReactNode }) {
  const latest = useRef(onOpen);
  latest.current = onOpen;
  const open = useCallback(() => {
    tick();
    latest.current();
  }, []);
  // Kept stable so re-renders don't tear down and re-register the native gesture handler on every update.
  const config = useMemo(
    () => ({
      activateAfterLongPress: HOLD_MS,
      onActivate: (event: { absoluteX: number; absoluteY: number }) => {
        "worklet";
        menuFinger.value = { down: true, x: event.absoluteX, y: event.absoluteY, startX: event.absoluteX, startY: event.absoluteY };
        scheduleOnRN(open);
      },
      onUpdate: (event: { absoluteX: number; absoluteY: number }) => {
        "worklet";
        menuFinger.value = { ...menuFinger.value, x: event.absoluteX, y: event.absoluteY };
      },
      onFinalize: () => {
        "worklet";
        if (menuFinger.value.down) menuFinger.value = { ...menuFinger.value, down: false };
      },
    }),
    [open],
  );
  const hold = usePanGesture(config);
  return (
    <GestureDetector gesture={hold}>
      <View collapsable={false}>{children}</View>
    </GestureDetector>
  );
}

/**
 * A button that is words, or an icon alone in an exact square, so that the capsule of glass around it is a circle. In a
 * toolbar the icon's size and color are set here, whoever passes it.
 */
export function TextButton({
  label,
  onPress,
  icon,
  disabled,
  off,
  accessibilityLabel,
  style,
  menu,
  on,
}: {
  /** What it sets is in force, such as a filter: in a toolbar of glass its icon takes the accent. */
  on?: boolean;
  /** It opens a menu. */
  menu?: boolean;
  /** Looks unavailable but still answers, to say why. An icon is coloured by whoever draws it. */
  off?: boolean;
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
  const { material } = useLook();
  const Item = toolbar ? GlassItem : PressScale;
  const press = () => {
    rememberAnchor(button.current, body);
    onPress();
  };
  if (material) {
    // Material's text button: label large in primary, a ripple instead of shrinking. An icon alone is an icon button.
    const ink = disabled || off ? colors.ink3 : colors.accent;
    const item = (
      <Pressable
        ref={button}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        android_ripple={ripple(ink, !label, label ? undefined : 20)}
        onPress={press}
        style={[styles.textButton, label ? styles.materialText : styles.materialIcon, style]}
      >
        {icon}
        {label ? <Text style={[type.label, { color: ink }]}>{label}</Text> : null}
      </Pressable>
    );
    return item;
  }
  const toolColor = disabled || off ? colors.ink3 : on ? colors.accent : colors.ink;
  const face = toolbar && isValidElement<IconProps>(icon) ? cloneElement(icon, { color: toolColor, size: TOOL_ICON }) : icon;
  const item = (
    <Item
      ref={button}
      to={1}
      dim={0.5}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={press}
      style={[label === undefined ? styles.iconButton : [styles.textButton, toolbar && styles.toolbarWord], style]}
    >
      {face}
      {label ? <Text numberOfLines={1} style={[type.label, toolbar && styles.glassLabel, { color: disabled || off ? colors.ink3 : toolbar ? colors.ink : colors.accent }]}>{label}</Text> : null}
    </Item>
  );
  return menu ? <HoldMenu onOpen={press}>{item}</HoldMenu> : item;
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
  const { material } = useLook();
  const m = useMaterial();
  const press = () => {
    rememberAnchor(button.current);
    onPress();
  };
  if (material) {
    // Material's filled, tonal and text buttons: 40 dp, fully round, label large, a ripple for the press.
    const face = disabled ? { fill: fill === "transparent" ? fill : offButton(m).fill, ink: offButton(m).ink } : { fill, ink };
    return (
      <Pressable
        ref={button}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: off, busy }}
        disabled={off}
        android_ripple={ripple(ink)}
        hitSlop={4}
        onPress={press}
        style={[styles.materialButton, { backgroundColor: face.fill }, style]}
      >
        {busy ? (
          <ActivityIndicator color={ink} />
        ) : (
          <Text numberOfLines={1} style={[type.label, { color: face.ink }]}>
            {label}
          </Text>
        )}
      </Pressable>
    );
  }
  const face = busy ? (
    <ActivityIndicator color={ink} />
  ) : (
    <Text numberOfLines={1} style={[type.label, glass && styles.glassLabel, { color: ink }]}>
      {label}
    </Text>
  );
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
          onPress={press}
          style={styles.glassPress}
        >
          {face}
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
      onPress={press}
      style={[styles.button, { backgroundColor: fill, borderRadius: shape.button }, disabled && styles.off, style]}
    >
      {face}
    </PressScale>
  );
}

export function PrimaryButton(props: ButtonProps) {
  const colors = useColors();
  return <FilledButton {...props} fill={colors.accent} ink={colors.onAccent} tint={colors.accent} />;
}

/**
 * `plain` draws the words in the text color, as the way out of a question does, and as every one is in Liquid Glass.
 * In Material it is the tonal button, `danger` the error container's, and `plain` a text button.
 */
export function SecondaryButton({ danger, plain, ...props }: ButtonProps & { danger?: boolean; plain?: boolean }) {
  const colors = useColors();
  const { glass, material } = useLook();
  const inGlass = use(InGlass);
  const m = useMaterial();
  if (material) {
    const [fill, ink] = danger ? [m.errorContainer, m.onErrorContainer] : plain ? ["transparent", m.primary] : [m.secondaryContainer, m.onSecondaryContainer];
    return <FilledButton {...props} fill={fill} ink={ink} />;
  }
  if (glass) {
    // GlassButton on a page, and GlassDialogClose's soft button in a pane of glass.
    return <FilledButton {...props} fill={inGlass ? withAlpha(colors.ink, 0.1) : colors.fill} ink={danger ? colors.danger : colors.ink} tint={colors.soft} />;
  }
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
  iconButton: { width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center" },
  textButton: { minHeight: TOUCH, minWidth: TOUCH, flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 12, gap: 6 },
  off: { opacity: 0.4 },
  button: { minHeight: 48, borderRadius: radius.large, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  glassButton: { minHeight: 48 },
  glassPress: { flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  // GlassButton's words are a step bolder than the Classic button's.
  glassLabel: { fontWeight: "600" },
  toolbarWord: { paddingHorizontal: 14 },
  materialButton: { minHeight: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, overflow: "hidden" },
  materialText: { minHeight: 40, minWidth: 48, paddingHorizontal: 12, borderRadius: 20, overflow: "hidden", gap: 8 },
  materialIcon: { width: 48, height: 48, borderRadius: 24 },
  notice: { flexDirection: "row", alignItems: "center", paddingLeft: 14, paddingRight: 6, minHeight: TOUCH + 8 },
  noticeText: { flex: 1, paddingVertical: 10, paddingRight: 8 },
});
