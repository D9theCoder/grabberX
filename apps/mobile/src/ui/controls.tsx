import { cloneElement, createContext, isValidElement, use, useCallback, useMemo, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { withAlpha } from "../core/material-color";
import { InAnchor, rememberAnchor } from "./anchor";
import { Glass, InGlass, useRealGlass } from "./glass";
import { CloseIcon } from "./icons";
import type { IconProps } from "./icons";
import { useLook } from "./look";
import { offButton, ripple } from "./material";
import { menuFinger, tick } from "./menu-finger";
import { PressScale } from "./motion";
import { Text } from "./text";
import { OnStage, radius, TOUCH, type, useColors, useMaterial, useShape } from "./theme";

const HOLD_MS = 220;

/** A capsule on a page of Liquid Glass: the PC's 32 px at the phone's text size. A finger gets 44 around it. */
export const PILL_HEIGHT = 36;

/** Set inside a floating toolbar, where buttons are drawn in the text color and not the accent. */
export const InToolbar = createContext(false);

/** The PC's toolbar draws a 16 px icon on 40 px of glass. This is that on 44 dp, with a little more for arm's length. */
const TOOL_ICON = 20;

/** Set inside a group's box: Liquid Glass's buttons there are the PC's white (#48484c in the dark) on the box's grey. */
export const InGroup = createContext(false);

/**
 * The colour that a button of glass on a page lies on, which is what it shows through itself. Null where buttons are
 * painted: in the other looks, in a pane of glass, on the viewer's stage, and with high contrast text on.
 */
export function usePageGlass(): string | null {
  const colors = useColors();
  const { glass } = useLook();
  const real = useRealGlass();
  const grouped = use(InGroup);
  const inGlass = use(InGlass);
  const staged = use(OnStage);
  if (!glass || !real || staged) return null;
  return grouped ? colors.sunken : inGlass ? null : colors.paper;
}

/** The body of a quiet button or of a setting's value in Liquid Glass: glass on a page, painted elsewhere. */
export function PillBody({ style, disabled, children }: { style?: StyleProp<ViewStyle>; disabled?: boolean; children: ReactNode }) {
  const ground = usePageGlass();
  const painted = useCapsuleFill();
  if (ground === null) return <View style={[styles.capsule, styles.edge, painted, style]}>{children}</View>;
  return (
    <Glass control inert={disabled} radius={PILL_HEIGHT / 2} ground={ground} style={style}>
      {children}
    </Glass>
  );
}

/** The fill of a painted capsule in Liquid Glass, for where it lies. */
export function useCapsuleFill() {
  const colors = useColors();
  return use(InGroup) ? { backgroundColor: colors.soft, borderColor: colors.line } : { backgroundColor: withAlpha(colors.ink, 0.1), borderColor: "transparent" };
}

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
 * toolbar the icon's size and color are set here, whoever passes it. On a page of Liquid Glass words lie in a capsule
 * of glass, as the PC's quiet buttons do; Classic has them bare, in blue.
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
  const { glass, material } = useLook();
  const pill = glass && !toolbar && label !== undefined;
  const lit = usePageGlass() !== null && pill;
  const Item = toolbar || lit ? GlassItem : PressScale;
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
  const content = (
    <>
      {face}
      {label ? (
        <Text numberOfLines={1} style={[type.label, glass && styles.glassLabel, { color: disabled || off ? colors.ink3 : glass ? colors.ink : colors.accent }]}>
          {label}
        </Text>
      ) : null}
    </>
  );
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
      style={[label === undefined ? styles.iconButton : pill ? styles.pillTarget : [styles.textButton, toolbar && styles.toolbarWord], style]}
    >
      {pill ? (
        <PillBody disabled={disabled} style={styles.pill}>
          {content}
        </PillBody>
      ) : (
        content
      )}
    </Item>
  );
  return menu ? <HoldMenu onOpen={press}>{item}</HoldMenu> : item;
}

interface ButtonProps {
  label: string;
  /** What a screen reader says, when the label is too short on its own. */
  accessibilityLabel?: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * A button that lies on the page, painted in `fill`. On a page of Liquid Glass it is glass, as the PC's are: `quiet`
 * clear, any other glass of its own colour.
 */
function FilledButton({ label, accessibilityLabel = label, onPress, busy, disabled, style, fill, ink, quiet }: ButtonProps & { fill: string; ink: string; quiet?: boolean }) {
  const shape = useShape();
  const button = useRef<ViewInstance>(null);
  const off = busy || disabled;
  const { glass, material } = useLook();
  const m = useMaterial();
  const ground = usePageGlass();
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
        accessibilityLabel={accessibilityLabel}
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
  if (ground !== null) {
    return (
      <Pressable
        ref={button}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: off, busy }}
        disabled={off}
        onPress={press}
        style={[styles.glassTarget, style]}
      >
        <Glass control inert={off} dim={disabled ? OFF : 1} radius={shape.button} ground={ground} tint={quiet ? undefined : { color: fill, strength: 1 }} style={[styles.button, styles.filling, styles.glassButton]}>
          {face}
        </Glass>
      </Pressable>
    );
  }
  return (
    <PressScale
      ref={button}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={press}
      style={[styles.button, { backgroundColor: fill, borderRadius: shape.button }, disabled && styles.off, style]}
    >
      {face}
    </PressScale>
  );
}

/** `danger` is the answer to a question that removes something. */
export function PrimaryButton({ danger, ...props }: ButtonProps & { danger?: boolean }) {
  const colors = useColors();
  return <FilledButton {...props} fill={danger ? colors.danger : colors.accent} ink={colors.onAccent} />;
}

/**
 * `plain` draws the words in the text color, as the way out of a question does, and as every one is in Liquid Glass.
 * In Material it is the tonal button, `danger` the error container's, and `plain` a text button.
 */
export function SecondaryButton({ danger, plain, ...props }: ButtonProps & { danger?: boolean; plain?: boolean }) {
  const colors = useColors();
  const { glass, material } = useLook();
  const m = useMaterial();
  if (material) {
    const [fill, ink] = danger ? [m.errorContainer, m.onErrorContainer] : plain ? ["transparent", m.primary] : [m.secondaryContainer, m.onSecondaryContainer];
    return <FilledButton {...props} fill={fill} ink={ink} />;
  }
  if (glass) {
    // GlassDialogClose's soft button.
    return <FilledButton {...props} quiet fill={withAlpha(colors.ink, 0.1)} ink={danger ? colors.danger : colors.ink} />;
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
  onClose,
}: {
  text: string;
  action?: string;
  onAction?: () => void;
  danger?: boolean;
  bare?: boolean;
  /** Puts a close button at the end, for a notice that would otherwise stay. */
  onClose?: () => void;
}) {
  const colors = useColors();
  const shape = useShape();
  // The action keeps the widest it has been, so "Try again" turning into "Trying…" moves nothing.
  const [widest, setWidest] = useState(0);
  const grouped = use(InGroup);
  return (
    <View accessibilityRole="alert" style={[styles.notice, { borderRadius: shape.field }, !bare && { backgroundColor: colors.sunken }]}>
      <Text style={[type.small, styles.noticeText, { color: danger ? colors.danger : colors.ink2 }]}>{text}</Text>
      {action && onAction ? (
        <View style={{ minWidth: widest }} onLayout={(event) => setWidest(Math.max(widest, event.nativeEvent.layout.width))}>
          {/* Its box is the grey of a group's. */}
          <InGroup value={grouped || !bare}>
            <TextButton label={action} onPress={onAction} />
          </InGroup>
        </View>
      ) : null}
      {onClose ? <CloseButton onPress={onClose} color={colors.ink2} /> : null}
    </View>
  );
}

/** The cross that closes a notice. */
export function CloseButton({ onPress, color }: { onPress: () => void; color: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onPress} hitSlop={4} style={styles.iconButton}>
      <CloseIcon color={color} size={20} />
    </Pressable>
  );
}

/** How much of a disabled button is left. */
const OFF = 0.4;

const styles = StyleSheet.create({
  capsule: { borderRadius: PILL_HEIGHT / 2 },
  edge: { borderWidth: StyleSheet.hairlineWidth },
  filling: { flexGrow: 1 },
  // The native glass measures itself as tall as the row it sits in; a button keeps the height of the painted one.
  glassButton: { height: 48, maxHeight: 48 },
  glassTarget: { justifyContent: "center" },
  iconButton: { width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center" },
  textButton: { minHeight: TOUCH, minWidth: TOUCH, flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 12, gap: 6 },
  off: { opacity: OFF },
  button: { minHeight: 48, borderRadius: radius.large, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  // GlassButton's words are a step bolder than the Classic button's.
  glassLabel: { fontWeight: "600" },
  pillTarget: { minHeight: TOUCH, alignItems: "center", justifyContent: "center" },
  pill: { minHeight: PILL_HEIGHT, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 14 },
  toolbarWord: { paddingHorizontal: 14 },
  materialButton: { minHeight: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, overflow: "hidden" },
  materialText: { minHeight: 40, minWidth: 48, paddingHorizontal: 12, borderRadius: 20, overflow: "hidden", gap: 8 },
  materialIcon: { width: 48, height: 48, borderRadius: 24 },
  notice: { flexDirection: "row", alignItems: "center", paddingLeft: 14, paddingRight: 6, minHeight: TOUCH + 8 },
  noticeText: { flex: 1, paddingVertical: 10, paddingRight: 8 },
});
