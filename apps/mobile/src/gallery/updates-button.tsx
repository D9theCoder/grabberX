/** The Library's ways to its New and Updates screens, at the top of the screen, with how much is in each. */
import type { ComponentType } from "react";
import { StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import { counted } from "../core/look";
import { TextButton } from "../ui/controls";
import { openScreen } from "../ui/go";
import { SparkleIcon } from "../ui/icons";
import type { IconProps } from "../ui/icons";
import { ReloadIcon } from "../ui/menu-icons";
import { useColors } from "../ui/theme";
import { BadgeWord } from "../ui/badge";

/** An icon with a count in the corner. A toolbar recolors and resizes it as it does any icon. */
function CountedIcon({ color, size = 22, count, of: Icon }: IconProps & { count: number; of: ComponentType<IconProps> }) {
  const colors = useColors();
  return (
    <View style={{ width: size, height: size }}>
      <Icon color={color} size={size} />
      {count > 0 ? (
        <View style={[styles.badge, { backgroundColor: colors.accent, borderColor: colors.paper }]}>
          <BadgeWord style={[styles.count, { color: colors.onAccent }]}>{count > 99 ? "99+" : formatCount(count)}</BadgeWord>
        </View>
      ) : null}
    </View>
  );
}

export function UpdatesButton({ count, checking }: { count: number; checking: boolean }) {
  const colors = useColors();
  const spoken = checking ? "Updates, checking for new posts" : count > 0 ? `Updates: ${counted(count, "account")}` : "Updates";
  return <TextButton accessibilityLabel={spoken} icon={<CountedIcon of={ReloadIcon} color={colors.accent} count={count} />} onPress={() => openScreen("/updates")} />;
}

export function NewButton({ count }: { count: number }) {
  const colors = useColors();
  return (
    <TextButton
      accessibilityLabel={count > 0 ? `New: ${counted(count, "post")}` : "New posts"}
      icon={<CountedIcon of={SparkleIcon} color={colors.accent} count={count} />}
      onPress={() => openScreen("/new")}
    />
  );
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
  count: { fontSize: 10, fontWeight: "700" },
});
