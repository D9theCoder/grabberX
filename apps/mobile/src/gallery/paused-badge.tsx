/**
 * Says that automatic updates skip an account, louder than a status word: the pause bars and "Paused" in the warning
 * color, as the PC's PausedMark does. Updating moved to the Updates screen, so a list row or a cover is where a paused
 * account has to stand out.
 */
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { DOT } from "../core/badges";
import { withAlpha } from "../core/material-color";
import { PauseBarsIcon } from "../ui/menu-icons";
import { useColors, useShape } from "../ui/theme";
import { BadgeWord } from "../ui/badge";

export function PausedBadge({ onCover = false, dot = false, style }: { onCover?: boolean; dot?: boolean; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const { badge } = useShape();
  // On a photo a tint would vanish, so a cover gets the page's own color behind the words.
  if (dot) return <View style={[styles.dot, { backgroundColor: colors.warn, borderColor: colors.paper }, style]} />;
  return (
    <View style={[styles.badge, { backgroundColor: onCover ? colors.paper : withAlpha(colors.warn, 0.14), borderRadius: badge }, style]}>
      <PauseBarsIcon color={colors.warn} size={10} />
      <BadgeWord style={{ color: colors.warn }}>Paused</BadgeWord>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { height: 18, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 3 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 1.5 },
});
