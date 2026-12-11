import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";
import { KeyboardAvoidingView, Pressable, StyleSheet, View } from "react-native";
import type { TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass } from "./glass";
import { PhotosIcon, SearchIcon } from "./icons";
import { bars, space, type, useColors } from "./theme";
import { TextInput } from "./text";

const SIZE = bars.floatingTabs - 8;

/** Takes the tab bar's place on the search screen: a way back, and the field, which rides up with the keyboard. */
export function SearchBar({ value, onChange, onClose }: { value: string; onChange: (value: string) => void; onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const input = useRef<TextInputInstance>(null);
  useFocusEffect(
    useCallback(() => {
      // The field takes focus once the screen is there; asked sooner, Android ignores it.
      const timer = setTimeout(() => input.current?.focus(), 100);
      return () => clearTimeout(timer);
    }, []),
  );
  return (
    <KeyboardAvoidingView behavior="padding" style={[StyleSheet.absoluteFill, styles.bottom]} pointerEvents="box-none">
      <View style={[styles.row, { paddingBottom: insets.bottom + space.small }]} pointerEvents="box-none">
        <Glass control radius={SIZE / 2}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to Library" onPress={onClose} style={styles.round}>
            <PhotosIcon color={colors.ink} />
          </Pressable>
        </Glass>
        <Glass surface radius={SIZE / 2} style={styles.field}>
          <SearchIcon color={colors.ink2} size={20} />
          <TextInput
            ref={input}
            accessibilityLabel="Search accounts"
            placeholder="Search accounts"
            placeholderTextColor={colors.ink2}
            value={value}
            onChangeText={onChange}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={[type.body, styles.input, { color: colors.ink }]}
          />
        </Glass>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  bottom: { justifyContent: "flex-end" },
  row: { flexDirection: "row", gap: space.medium, paddingHorizontal: space.screen },
  round: { width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" },
  field: { flex: 1, height: SIZE, flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.screen },
  input: { flex: 1, height: "100%", padding: 0 },
});
