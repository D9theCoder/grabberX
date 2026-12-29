/** Something is on its way, for as long as nobody can say. Every look's own: Android's spinner, or Material's shape that changes as it turns. */
import { ActivityIndicator, processColor, StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { LoadingShapeView } from "../../modules/system";
import { useLook } from "./look";
import { useColors, useMaterial } from "./theme";

const SHAPE = { small: 16, medium: 24, large: 38 };
/** LoadingIndicatorTokens: the disc behind the shape where a whole page waits. */
const DISC = 48;

export function Loading({
  size = "page",
  color,
  label,
  style,
}: {
  /** `page` stands alone where content will be; the others lie in a line, a button, or over a video. */
  size?: "small" | "medium" | "large" | "page";
  /** The accent unless given. */
  color?: string;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  const m = useMaterial();
  const { material } = useLook();
  if (!material || !LoadingShapeView) {
    return <ActivityIndicator accessibilityLabel={label} size={size === "small" ? 12 : size === "large" ? "large" : "small"} color={color ?? colors.accent} style={style} />;
  }
  const page = size === "page";
  const side = SHAPE[page ? "large" : size];
  const shape = <LoadingShapeView tone={processColor(color ?? (page ? m.onPrimaryContainer : colors.accent)) as number} style={{ width: side, height: side }} />;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{ busy: true }} style={[styles.middle, style]}>
      {page ? <View style={[styles.disc, { backgroundColor: m.primaryContainer }]}>{shape}</View> : shape}
    </View>
  );
}

const styles = StyleSheet.create({
  middle: { alignItems: "center", justifyContent: "center" },
  disc: { width: DISC, height: DISC, borderRadius: DISC / 2, alignItems: "center", justifyContent: "center" },
});
