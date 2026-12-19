import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet } from "react-native";
import { GlassItem } from "../ui/controls";
import { Glass } from "../ui/glass";
import { useLook } from "../ui/look";
import { ripple } from "../ui/material";
import { PressScale } from "../ui/motion";
import { ON_STAGE } from "../ui/theme";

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

const styles = StyleSheet.create({
  button: { width: STAGE_TOUCH, height: STAGE_TOUCH, alignItems: "center", justifyContent: "center" },
  filled: { overflow: "hidden" },
});
