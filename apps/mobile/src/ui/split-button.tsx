/** Material 3 Expressive's split button: what is done most, and beside it an arrow with the other ways to do it. */
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useDerivedValue, withSpring } from "react-native-reanimated";
import { BUTTON, PIECE_GAP, splitCorners, SPRINGS } from "../core/expressive";
import type { ButtonSize } from "../core/expressive";
import { rememberAnchor } from "./anchor";
import { DropDownIcon } from "./icons";
import { Loading } from "./loading";
import { useLook } from "./look";
import { Morph, offButton } from "./material";
import { afterClosing, Menu } from "./overlays";
import { Text } from "./text";
import { materialType, useMaterial } from "./theme";

export function SplitButton({
  label,
  accessibilityLabel = label,
  icon,
  onPress,
  busy,
  disabled,
  menuDisabled = disabled,
  menuLabel,
  menu,
  size = "small",
  tonal,
  stretch,
  style,
}: {
  label: string;
  accessibilityLabel?: string;
  icon?: (color: string) => ReactNode;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  /** The other ways may still be open when the first is not. */
  menuDisabled?: boolean;
  /** What a screen reader says of the arrow. */
  menuLabel: string;
  /** The rows of its menu; `choose` closes it before a row does its thing. */
  menu: (choose: (run: () => void) => () => void) => ReactNode;
  size?: ButtonSize;
  /** The quieter of the two, for one beside other buttons. */
  tonal?: boolean;
  /** As wide as it can be. */
  stretch?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const m = useMaterial();
  const { still } = useLook();
  const [open, setOpen] = useState(false);
  const arrow = useRef<ViewInstance>(null);
  const turned = useDerivedValue(() => (still ? Number(open) : withSpring(open ? 1 : 0, SPRINGS.fast)), [open, still]);
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: `${180 * turned.value}deg` }] }));
  const { height, padding } = BUTTON[size];
  const face = (off: boolean | undefined) => (off ? offButton(m) : tonal ? { fill: m.secondaryContainer, ink: m.onSecondaryContainer } : { fill: m.primary, ink: m.onPrimary });
  const action = face(disabled && !busy);
  const more = face(menuDisabled);
  return (
    <View style={[styles.row, stretch && styles.stretch, style]}>
      <Morph
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: disabled || busy, busy }}
        disabled={disabled || busy}
        {...splitCorners("action", height)}
        fill={action.fill}
        ink={action.ink}
        onPress={onPress}
        style={[styles.half, { minHeight: height, paddingLeft: padding, paddingRight: size === "small" ? 12 : padding }, stretch && styles.fill]}
      >
        {busy ? (
          <Loading size="medium" color={action.ink} />
        ) : (
          <>
            {icon?.(action.ink)}
            <Text numberOfLines={1} style={[size === "small" ? materialType.labelLarge : materialType.titleMedium, { color: action.ink }]}>
              {label}
            </Text>
          </>
        )}
      </Morph>
      <Morph
        ref={arrow}
        accessibilityRole="button"
        accessibilityLabel={menuLabel}
        accessibilityState={{ disabled: menuDisabled, expanded: open }}
        disabled={menuDisabled}
        {...splitCorners("menu", height, open)}
        fill={more.fill}
        ink={more.ink}
        onPress={() => {
          rememberAnchor(arrow.current);
          setOpen(true);
        }}
        style={[styles.half, { minHeight: height, width: size === "small" ? 48 : height }]}
      >
        <Animated.View style={turn}>
          <DropDownIcon filled color={more.ink} size={size === "small" ? 22 : 26} />
        </Animated.View>
      </Morph>
      <Menu open={open} onClose={() => setOpen(false)}>
        {menu(afterClosing(() => setOpen(false)))}
      </Menu>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: PIECE_GAP },
  stretch: { alignSelf: "stretch" },
  fill: { flex: 1 },
  half: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
});
