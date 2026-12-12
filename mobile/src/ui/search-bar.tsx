import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { KeyboardAvoidingView, Pressable, StyleSheet, View } from "react-native";
import type { TextInputInstance } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass, useRealGlass } from "./glass";
import { CloseIcon, PhotosIcon, SearchIcon } from "./icons";
import { useLook } from "./look";
import { GLASS_SPRING } from "./motion";
import { bars, space, type, useColors } from "./theme";
import { TextInput } from "./text";

const SIZE = bars.floatingTabs - 8;
/** What the field's end gives up to the clear droplet: the droplet and the gap before it. */
const ROOM = SIZE + space.small;

/** Takes the tab bar's place on the search screen: a way back, and the field, which rides up with the keyboard. */
export function SearchBar({ value, onChange, onClose }: { value: string; onChange: (value: string) => void; onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const input = useRef<TextInputInstance>(null);
  // GlassInput's clear button: a droplet of the field's own glass that pinches off its end once there is text.
  const droplet = useRealGlass();
  const typed = value.length > 0;
  const { still } = useLook();
  const out = useSharedValue(typed ? 1 : 0);
  useEffect(() => {
    const target = typed ? 1 : 0;
    out.value = still ? target : withSpring(target, typed ? GLASS_SPRING.dropletOut : GLASS_SPRING.dropletIn);
  }, [typed, still, out]);
  const clearing = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, (out.value - 0.5) / 0.4)),
    transform: [{ translateX: (1 - Math.min(1, out.value)) * -ROOM }, { scale: 0.7 + 0.3 * Math.min(1, Math.max(0, out.value)) }],
  }));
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
        <Glass surface radius={SIZE / 2} drop={droplet ? { out: typed ? 1 : 0, size: SIZE, room: ROOM } : undefined} style={styles.field}>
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
            style={[type.body, styles.input, { color: colors.ink }, droplet && typed && { marginRight: ROOM }]}
          />
          {droplet ? (
            <Animated.View style={[styles.clear, clearing]} pointerEvents={typed ? "auto" : "none"}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear search"
                onPress={() => {
                  onChange("");
                  input.current?.focus();
                }}
                style={styles.round}
              >
                <CloseIcon color={colors.ink} size={18} />
              </Pressable>
            </Animated.View>
          ) : null}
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
  clear: { position: "absolute", right: 0, top: 0 },
});
