import { StyleSheet } from "react-native";
import { useLook } from "./look";
import { Chip } from "./material";
import { PressScale } from "./motion";
import { Text } from "./text";
import { TOUCH, type, useColors } from "./theme";

const HEIGHT = 34;

/** A choice on the page as a word: one of several (`radio`), or one that is on or off. Painted, as it lies on the page. */
export function WordChip({ label, accessibilityLabel = label, on, role = "radio", onPress }: { label: string; accessibilityLabel?: string; on: boolean; role?: "radio" | "button"; onPress: () => void }) {
  const colors = useColors();
  const { material } = useLook();
  if (material) return <Chip role={role} tick label={label} accessibilityLabel={accessibilityLabel} on={on} onPress={onPress} />;
  return (
    <PressScale
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={role === "radio" ? { checked: on } : { selected: on }}
      hitSlop={{ top: (TOUCH - HEIGHT) / 2, bottom: (TOUCH - HEIGHT) / 2 }}
      onPress={onPress}
      style={[styles.chip, { backgroundColor: on ? colors.solid : colors.fill }]}
    >
      <Text numberOfLines={1} style={[type.label, { color: on ? colors.onAccent : colors.ink }]}>
        {label}
      </Text>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  chip: { height: HEIGHT, justifyContent: "center", paddingHorizontal: 14, borderRadius: HEIGHT / 2 },
});
