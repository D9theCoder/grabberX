/**
 * Says that automatic updates skip an account, louder than a status word: the pause bars and "Paused" in the warning
 * color, as the PC's PausedMark does. Updating moved to the Updates screen, so a list row or a cover is where a paused
 * account has to stand out.
 */
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { withAlpha } from "../core/material-color";
import { PauseBarsIcon } from "../ui/menu-icons";
import { useColors, useShape } from "../ui/theme";
import { Text } from "../ui/text";

export function PausedBadge({ onCover = false, dot = false, style }: { onCover?: boolean; dot?: boolean; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const { badge } = useShape();
  // On a photo a tint would vanish, so a cover gets the page's own color behind the words.
  if (dot) return <View style={[styles.dot, { backgroundColor: colors.warn, borderColor: colors.paper }, style]} />;
  return (
    <View style={[styles.badge, { backgroundColor: onCover ? colors.paper : withAlpha(colors.warn, 0.14), borderRadius: badge }, style]}>
      <PauseBarsIcon color={colors.warn} size={10} />
      <Text style={[styles.word, { color: colors.warn }]}>Paused</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { height: 18, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 3 },
  word: { fontSize: 11, lineHeight: 14, fontWeight: "600" },
  dot: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
});
