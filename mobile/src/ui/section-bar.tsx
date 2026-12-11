import type { ReactNode } from "react";
import { View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { useLook } from "./look";
import { useColors } from "./theme";

/**
 * The line that names a part of a grid. Classic paints it solid, because it stays at the top while that part
 * scrolls. In Liquid Glass it scrolls with the grid and needs no background.
 */
export function SectionBar({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }) {
  const { glass } = useLook();
  const { paper } = useColors();
  return <View style={[style, !glass && { backgroundColor: paper }]}>{children}</View>;
}
