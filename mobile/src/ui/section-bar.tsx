import { LinearGradient } from "expo-linear-gradient";
import type { ReactNode } from "react";
import { View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { useLook } from "./look";
import { useColors } from "./theme";

/**
 * The line that names a part of a grid and stays at the top while that part scrolls. Classic paints it solid;
 * Liquid Glass fades it out, so it has no hard edge.
 */
export function SectionBar({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }) {
  const { glass } = useLook();
  const { paper } = useColors();
  if (glass) {
    return (
      <LinearGradient colors={[`${paper}f2`, `${paper}d9`, `${paper}00`]} locations={[0, 0.65, 1]} style={style}>
        {children}
      </LinearGradient>
    );
  }
  return <View style={[style, { backgroundColor: paper }]}>{children}</View>;
}
