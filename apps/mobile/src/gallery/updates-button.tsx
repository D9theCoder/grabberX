/** The Library's way to its Updates screen, at the top of the screen, with how many accounts wait or are updating. */
import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import { counted } from "../core/look";
import { TextButton } from "../ui/controls";
import type { IconProps } from "../ui/icons";
import { ReloadIcon } from "../ui/menu-icons";
import { useColors } from "../ui/theme";
import { Text } from "../ui/text";

/** The update arrows with a count in the corner. A toolbar recolors and resizes it as it does any icon. */
function UpdatesIcon({ color, size = 22, count }: IconProps & { count: number }) {
  const colors = useColors();
  return (
    <View style={{ width: size, height: size }}>
      <ReloadIcon color={color} size={size} />
      {count > 0 ? (
        <View style={[styles.badge, { backgroundColor: colors.accent, borderColor: colors.paper }]}>
          <Text style={[styles.count, { color: colors.onAccent }]}>{count > 99 ? "99+" : formatCount(count)}</Text>
        </View>
      ) : null}
    </View>
  );
}

export function UpdatesButton({ count, checking }: { count: number; checking: boolean }) {
  const colors = useColors();
  const spoken = checking ? "Updates, checking for new posts" : count > 0 ? `Updates: ${counted(count, "account")}` : "Updates";
  return <TextButton accessibilityLabel={spoken} icon={<UpdatesIcon color={colors.accent} count={count} />} onPress={() => router.push("/updates")} />;
}

const styles = StyleSheet.create({
  badge: {
    position: "absolute",
    top: -6,
    right: -9,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    borderWidth: 1.5,
    paddingHorizontal: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  count: { fontSize: 10, lineHeight: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
});
