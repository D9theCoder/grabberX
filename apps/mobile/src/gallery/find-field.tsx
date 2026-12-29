import { useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { TextInputInstance } from "react-native";
import { useCapsuleFill } from "../ui/controls";
import { CloseIcon, SearchIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { ripple } from "../ui/material";
import { TextInput } from "../ui/text";
import { radius, space, type, useColors } from "../ui/theme";

const HEIGHT = 44;
/** Material's search bar. */
const MATERIAL_HEIGHT = 56;

/** Narrows the list it heads to what is typed: a painted capsule in Liquid Glass, as the PC's is on a page. */
export function FindField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const colors = useColors();
  const { glass, material } = useLook();
  const input = useRef<TextInputInstance>(null);
  const painted = useCapsuleFill();
  const height = material ? MATERIAL_HEIGHT : HEIGHT;
  const content = (
    <>
      <SearchIcon color={colors.ink2} size={20} />
      <TextInput
        ref={input}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors.ink2}
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        style={[type.body, styles.input, { color: colors.ink }]}
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear"
          android_ripple={material ? ripple(colors.ink2, true, 20) : undefined}
          onPress={() => {
            onChange("");
            input.current?.focus();
          }}
          style={[styles.clear, { width: height, height }]}
        >
          <CloseIcon color={colors.ink2} size={18} />
        </Pressable>
      ) : (
        <View style={{ width: height }} />
      )}
    </>
  );
  return (
    <View
      style={[
        styles.field,
        { height, borderRadius: glass || material ? height / 2 : radius.medium, backgroundColor: material ? colors.surface : colors.fill },
        glass && painted,
      ]}
    >
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { flexDirection: "row", alignItems: "center", gap: space.small, paddingLeft: space.screen, marginHorizontal: space.screen, marginBottom: space.medium },
  input: { flex: 1, height: "100%", padding: 0 },
  clear: { alignItems: "center", justifyContent: "center" },
});
