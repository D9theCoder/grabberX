import { cloneElement, createContext, isValidElement, use, useCallback, useMemo, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { BUTTON, evenly } from "../core/expressive";
import type { ButtonSize } from "../core/expressive";
import { InAnchor, rememberAnchor } from "./anchor";
import { FlatMotion, useRealGlass } from "./glass";
import { CloseIcon } from "./icons";
import type { IconProps } from "./icons";
import { Loading } from "./loading";
import { useLook } from "./look";
import { IconButton, InTopBar, Morph, offButton } from "./material";
import { menuFinger, tick } from "./menu-finger";
import { PressScale } from "./motion";
import { Text } from "./text";
import { materialType, radius, SEEN, TOUCH, type, useColors, useMaterial, useShape } from "./theme";

const HOLD_MS = 220;

/** A capsule on a page of Liquid Glass: the PC's 32 px at the phone's text size. A finger gets 44 around it. */
export const PILL_HEIGHT = 36;

/** Set inside a floating toolbar, where buttons are drawn in the text color and not the accent. */
export const InToolbar = createContext(false);

/** The PC's toolbar draws a 16 px icon on 40 px of glass. This is that on 44 dp, with a little more for arm's length. */
const TOOL_ICON = 20;

/** Set inside a group's box. */
export const InGroup = createContext(false);

/** The body of a quiet button or of a setting's value in Liquid Glass. */
export function PillBody({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const painted = useCapsuleFill();
  return <FlatMotion style={[styles.capsule, painted, style]}>{children}</FlatMotion>;
}

/**
 * The paint of a button on a page or in a sheet in Liquid Glass. Its fill is its edge: a line comes only with Android's high contrast text. It is never glass there: glass is for what floats and
 * for what lies over photos and video (docs/DESIGN.md §8.2).
 */
export function useCapsuleFill() {
  const colors = useColors();
  const { solid } = useLook();
  return { backgroundColor: colors.button, borderColor: colors.ink2, borderWidth: solid ? 1 : 0 };
}

/** The same for a field, which has a line round it: white on an almost white page, it would have no edge. */
export function useFieldFill() {
  const colors = useColors();
  return { backgroundColor: colors.field, borderColor: colors.line, borderWidth: StyleSheet.hairlineWidth };
}

/** A button on a body that answers the press for it, glass or `FlatMotion`: on its own it neither shrinks nor dims. */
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
 * toolbar the icon's size and color are set here, whoever passes it. On a page of Liquid Glass words lie in a painted
 * capsule, as the PC's quiet buttons do; Classic has them bare, in blue.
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
  const topBar = use(InTopBar);
  const pill = glass && !toolbar && label !== undefined;
  const Item = toolbar || pill ? GlassItem : PressScale;
  const press = () => {
    rememberAnchor(button.current, body);
    onPress();
  };
  if (material) {
    // Material's text button: label large in primary, with corners for the press. An icon alone is an icon button, which
    // the top app bar gives a disc of its own.
    const ink = disabled || off ? colors.ink3 : colors.accent;
    if (!label) {
      const drawn = (color: string) => (topBar && isValidElement<IconProps>(icon) ? cloneElement(icon, { color: disabled || off ? colors.ink3 : on ? colors.accent : color }) : icon);
      return <IconButton ref={button} label={accessibilityLabel} icon={drawn} tone={topBar ? "tonal" : "plain"} disabled={disabled} onPress={press} style={style} />;
    }
    return (
      <Morph
        ref={button}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        hitSlop={4}
        rest={evenly(BUTTON.small.height / 2)}
        pressed={evenly(BUTTON.small.pressed)}
        ink={ink}
        onPress={press}
        style={[styles.textButton, styles.materialText, style]}
      >
        {icon}
        <Text style={[type.label, { color: ink }]}>{label}</Text>
      </Morph>
    );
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
      dim={0.6}
      hitSlop={label === undefined || toolbar ? (TOUCH - SEEN) / 2 : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={press}
      style={[label === undefined ? styles.iconButton : pill ? styles.pillTarget : [styles.textButton, toolbar && styles.toolbarWord], style]}
    >
      {pill ? (
        <PillBody style={styles.pill}>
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
  /** What a whole screen is for. Material draws it a size larger. */
  main?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** A button that lies on the page, painted in `fill`; `quiet` is Liquid Glass's grey capsule. */
function FilledButton({ label, accessibilityLabel = label, onPress, busy, disabled, main, style, fill, ink, quiet }: ButtonProps & { fill: string; ink: string; quiet?: boolean }) {
  const shape = useShape();
  const button = useRef<ViewInstance>(null);
  const off = busy || disabled;
  const { glass, material } = useLook();
  const moves = useRealGlass() && glass;
  const m = useMaterial();
  const painted = useCapsuleFill();
  const press = () => {
    rememberAnchor(button.current);
    onPress();
  };
  if (material) {
    // Material's filled, tonal and text buttons: fully round, with corners while pressed.
    const face = disabled && !busy ? { fill: fill === "transparent" ? fill : offButton(m).fill, ink: offButton(m).ink } : { fill, ink };
    const size: ButtonSize = main ? "medium" : "small";
    return (
      <Morph
        ref={button}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: off, busy }}
        disabled={off}
        hitSlop={4}
        rest={evenly(BUTTON[size].height / 2)}
        pressed={evenly(BUTTON[size].pressed)}
        fill={face.fill}
        ink={face.ink}
        onPress={press}
        style={[styles.materialButton, { minHeight: BUTTON[size].height, paddingHorizontal: BUTTON[size].padding }, style]}
      >
        {busy ? (
          <Loading size="medium" color={ink} />
        ) : (
          <Text numberOfLines={1} style={[main ? materialType.titleMedium : type.label, { color: face.ink }]}>
            {label}
          </Text>
        )}
      </Morph>
    );
  }
  const face = busy ? (
    <Loading color={ink} />
  ) : (
    <Text numberOfLines={1} style={[type.label, glass && styles.glassLabel, { color: ink }]}>
      {label}
    </Text>
  );
  const body = [styles.button, { borderRadius: shape.button }, quiet ? painted : { backgroundColor: fill }, disabled && styles.off, style];
  const answers = {
    ref: button,
    accessibilityRole: "button",
    accessibilityLabel,
    accessibilityState: { disabled: off, busy },
    disabled: off,
    onPress: press,
  } as const;
  if (moves) {
    return (
      <FlatMotion off={disabled} style={body}>
        {face}
        <Pressable {...answers} style={StyleSheet.absoluteFill} />
      </FlatMotion>
    );
  }
  return (
    <PressScale {...answers} style={body}>
      {face}
    </PressScale>
  );
}

/** `danger` is the answer to a question that removes something. */
export function PrimaryButton({ danger, ...props }: ButtonProps & { danger?: boolean }) {
  const colors = useColors();
  return <FilledButton {...props} fill={danger ? colors.danger : colors.solid} ink={colors.onAccent} />;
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
    return <FilledButton {...props} quiet fill={colors.fill} ink={danger ? colors.danger : colors.ink} />;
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
    <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onPress} hitSlop={(TOUCH - SEEN) / 2} style={styles.iconButton}>
      <CloseIcon color={color} size={20} />
    </Pressable>
  );
}

/** How much of a disabled button is left. */
const OFF = 0.4;

const styles = StyleSheet.create({
  capsule: { borderRadius: PILL_HEIGHT / 2 },
  iconButton: { width: SEEN, height: SEEN, alignItems: "center", justifyContent: "center" },
  textButton: { minHeight: TOUCH, minWidth: TOUCH, flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 12, gap: 6 },
  off: { opacity: OFF },
  button: { minHeight: 48, borderRadius: radius.large, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  // GlassButton's words are a step bolder than the Classic button's.
  glassLabel: { fontWeight: "600" },
  pillTarget: { minHeight: TOUCH, alignItems: "center", justifyContent: "center" },
  pill: { minHeight: PILL_HEIGHT, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 14 },
  // As tall as the capsule round it: any taller, and the word hangs below its middle.
  toolbarWord: { minHeight: SEEN, paddingHorizontal: 14 },
  materialButton: { alignItems: "center", justifyContent: "center" },
  materialText: { minHeight: 40, minWidth: 48, paddingHorizontal: 12, gap: 8 },
  notice: { flexDirection: "row", alignItems: "center", paddingLeft: 14, paddingRight: 6, minHeight: TOUCH + 8 },
  noticeText: { flex: 1, paddingVertical: 10, paddingRight: 8 },
});
