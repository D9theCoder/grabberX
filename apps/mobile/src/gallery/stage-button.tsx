import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ViewStyle } from "react-native";
import { GlassItem } from "../ui/controls";
import { Glass } from "../ui/glass";
import { useLook } from "../ui/look";
import { ripple } from "../ui/material";
import { PressScale } from "../ui/motion";
import { ON_STAGE, useShape } from "../ui/theme";

/** The viewer's buttons are found without looking, often in the dark: Android's own 48 dp, and not the app's 44. */
export const STAGE_TOUCH = 48;

/**
 * A button on the viewer's stage: it shrinks under the finger, or in Material ripples. `flat` has
 * no glass under it; `filled` is the color on a button with a fill of its own, which the ripple then stays inside.
 */
export function StageButton({ flat, filled, style, children, ...props }: Omit<ComponentProps<typeof PressScale>, "to" | "dim"> & { flat?: boolean; filled?: string }) {
  const { material } = useLook();
  if (material) {
    return (
      <Pressable accessibilityRole="button" android_ripple={filled ? ripple(filled) : ripple(ON_STAGE, true, STAGE_TOUCH / 2)} {...props} style={[styles.button, filled !== undefined && styles.filled, style]}>
        {children}
      </Pressable>
    );
  }
  const Item = flat ? PressScale : GlassItem;
  return (
    <Item accessibilityRole="button" to={0.9} dim={0.6} {...props} style={[styles.button, style]}>
      {children}
    </Item>
  );
}

/** A button in the header over a stage: plain in Classic, on a circle of glass in Liquid Glass. */
export function StageRound({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  const { glass } = useLook();
  const button = (
    <StageButton accessibilityLabel={label} onPress={onPress}>
      {children}
    </StageButton>
  );
  return glass ? (
    <Glass clear control radius={STAGE_TOUCH / 2}>
      {button}
    </Glass>
  ) : (
    button
  );
}

/** White words over a file that may be white: Liquid Glass gives them a ground, as the other looks shade the edge of the screen. */
export function StageTitle({ children }: { children: ReactNode }) {
  const { glass } = useLook();
  return glass ? (
    <Glass clear radius={STAGE_TOUCH / 2} style={styles.titleGlass}>
      {children}
    </Glass>
  ) : (
    children
  );
}

/** A small sign over a file, such as the spinner: on glass in Liquid Glass, else on `ground`. Nothing on it can be pressed. */
export function StageSign({ radius, ground, style, children }: { radius: number; ground: string; style: ViewStyle; children: ReactNode }) {
  const { glass } = useLook();
  return glass ? (
    <Glass clear radius={radius} style={style} pointerEvents="none">
      {children}
    </Glass>
  ) : (
    <View style={[style, { borderRadius: radius, backgroundColor: ground }]} pointerEvents="none">
      {children}
    </View>
  );
}

/** What the viewer has to say, over the file: on glass in Liquid Glass. */
export function StageNote({ style, touchable, children }: { style: ViewStyle; touchable: boolean; children: ReactNode }) {
  const { glass } = useLook();
  const { field } = useShape();
  const place = [styles.message, touchable && styles.messageWithAction, style];
  const pointerEvents = touchable ? "box-none" : "none";
  return glass ? (
    <Glass clear radius={field} style={place} pointerEvents={pointerEvents}>
      {children}
    </Glass>
  ) : (
    <View style={[place, styles.messageGround, { borderRadius: field }]} pointerEvents={pointerEvents}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  button: { width: STAGE_TOUCH, height: STAGE_TOUCH, alignItems: "center", justifyContent: "center" },
  filled: { overflow: "hidden" },
  titleGlass: { height: STAGE_TOUCH, maxWidth: "94%", alignItems: "center", justifyContent: "center", paddingHorizontal: 18 },
  message: { position: "absolute", left: 12, right: 12, paddingHorizontal: 12, paddingVertical: 8 },
  messageGround: { backgroundColor: "rgba(14,14,14,0.85)" },
  messageWithAction: { flexDirection: "row", alignItems: "center", paddingVertical: 0, paddingRight: 0 },
});
