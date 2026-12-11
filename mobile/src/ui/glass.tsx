import { Backdrop, Glass as LiquidGlass } from "@onlymoein/liquidglass-native";
import { useColorScheme, View } from "react-native";
import type { ViewProps } from "react-native";
import { glassMaterial } from "../core/glass-settings";
import { useLook } from "./look";

/**
 * What the glass in front of it shows. Android glass can't see behind itself, so the glass must be a later sibling
 * of the backdrop, never inside it.
 */
export { Backdrop };

/**
 * The material of the floating controls in Liquid Glass, drawn by liquidglass: it blurs, tints and bends what is
 * behind it, as set in Settings → Glass. `clear` is for glass over photos and video, `control` for glass that is
 * pressed. With the phone's high contrast text on, it is solid.
 */
export function Glass({ radius, clear, control, style, children, ...props }: ViewProps & { radius: number; clear?: boolean; control?: boolean }) {
  const { solid, glassSettings } = useLook();
  const dark = useColorScheme() === "dark";
  if (solid) {
    return (
      <View {...props} style={[{ borderRadius: radius, backgroundColor: clear ? "#1c1c1e" : dark ? "#2c2c2e" : "#ffffff" }, style]}>
        {children}
      </View>
    );
  }
  return (
    <LiquidGlass
      {...props}
      {...glassMaterial(glassSettings, Boolean(clear))}
      interactive={control && glassSettings.touch}
      style={[{ borderRadius: radius }, style]}
    >
      {children}
    </LiquidGlass>
  );
}
