import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { KeyboardAvoidingView, Pressable, StyleSheet, View } from "react-native";
import type { TextInputInstance } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass, useRealGlass } from "./glass";
import { CloseIcon, PhotosIcon, SearchIcon } from "./icons";
import { useLook } from "./look";
import { bars, space, type, useColors } from "./theme";
import { TextInput } from "./text";

const SIZE = bars.floatingTabs - 8;
/** What the field's end gives up to the clear droplet: the droplet and the gap before it (APART in glass-input.tsx). */
const ROOM = SIZE * 1.25;
const EASE = Easing.bezier(0.2, 0.8, 0.2, 1);

/** Takes the tab bar's place on the search screen: a way back, and the field, which rides up with the keyboard. */
export function SearchBar({ value, onChange, onClose }: { value: string; onChange: (value: string) => void; onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const input = useRef<TextInputInstance>(null);
  // GlassInput's clear button: a droplet of the field's own glass that pinches off its end once there is text.
  const droplet = useRealGlass();
  const typed = value.length > 0;
  const { still } = useLook();
  // The cross comes in out of a blur once the droplet has pinched off, and the text's room closes as the body pulls back.
  const cross = useSharedValue(typed ? 1 : 0);
  const room = useSharedValue(typed ? 1 : 0);
  useEffect(() => {
    const target = typed ? 1 : 0;
    if (still) {
      cross.value = target;
      room.value = target;
      return;
    }
    cross.value = typed ? withDelay(150, withTiming(1, { duration: 300, easing: EASE })) : withTiming(0, { duration: 150, easing: EASE });
    room.value = withTiming(target, { duration: 300, easing: EASE });
  }, [typed, still, cross, room]);
  const clearing = useAnimatedStyle(() => ({
    opacity: 0.7 * cross.value,
    filter: [{ blur: 6 * (1 - cross.value) }],
    transform: [{ scale: 0.4 + 0.6 * cross.value }],
  }));
  const parted = useAnimatedStyle(() => ({ marginRight: droplet ? (ROOM - space.screen / 2) * room.value : 0 }));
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
          <Animated.View style={[styles.words, parted]}>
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
          </Animated.View>
          {droplet ? (
            <View style={styles.clear} pointerEvents={typed ? "auto" : "none"} importantForAccessibility={typed ? "auto" : "no-hide-descendants"}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear search"
                onPress={() => {
                  onChange("");
                  input.current?.focus();
                }}
                style={styles.round}
              >
                <Animated.View style={clearing}>
                  <CloseIcon color={colors.ink} size={18} />
                </Animated.View>
              </Pressable>
            </View>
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
  words: { flex: 1, height: "100%" },
  input: { flex: 1, padding: 0 },
  clear: { position: "absolute", right: 0, top: 0 },
});
