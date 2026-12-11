import { useEffect } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Backdrop, Glass } from "./glass";
import { SearchIcon } from "./icons";
import { useLook } from "./look";
import { useFloatingTabs } from "./tab-space";
import { bars, space, useColors } from "./theme";

export interface Tab {
  key: string;
  label: string;
  icon: (color: string) => ReactNode;
  current: boolean;
  onPress: () => void;
}

/** It lies over the screens, so taking it away for a selection or the viewer moves nothing under it. */
export function TabBar({ tabs, onSearch }: { tabs: Tab[]; onSearch: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  if (useLook().glass) return <FloatingTabBar tabs={tabs} onSearch={onSearch} />;
  return (
    <View
      accessibilityRole="tablist"
      style={[styles.bar, { backgroundColor: colors.paper, borderTopColor: colors.line, paddingBottom: insets.bottom }]}
    >
      {tabs.map((tab) => {
        const color = tab.current ? colors.accent : colors.ink2;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: tab.current }}
            onPress={tab.onPress}
            style={({ pressed }) => [styles.tab, pressed && { opacity: 0.5 }]}
          >
            {tab.icon(color)}
            <Text style={[styles.label, { color }]}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const SIZE = bars.floatingTabs;

/** A capsule of tabs with search on its own beside it. Scrolling down shrinks the capsule to the current tab. */
function FloatingTabBar({ tabs, onSearch }: { tabs: Tab[]; onSearch: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { still } = useLook();
  const { small, expand, front } = useFloatingTabs();
  const full = width - space.screen * 2 - SIZE - space.medium;
  const shrunk = useSharedValue(small ? 1 : 0);
  const current = tabs.find((tab) => tab.current);

  useEffect(() => {
    const to = small ? 1 : 0;
    shrunk.value = still ? to : withTiming(to, { duration: 260, easing: Easing.out(Easing.cubic) });
  }, [small, still, shrunk]);

  const capsule = useAnimatedStyle(() => ({ width: full + (SIZE - full) * shrunk.value }));
  const all = useAnimatedStyle(() => ({ opacity: 1 - shrunk.value }));
  const one = useAnimatedStyle(() => ({ opacity: shrunk.value }));

  return (
    <Backdrop value={front}>
      <View style={[styles.floating, { bottom: insets.bottom + space.small }]} pointerEvents="box-none">
        <Animated.View style={capsule}>
          <Glass radius={SIZE / 2} style={styles.fill}>
            <View style={styles.clip}>
              <Animated.View
                accessibilityRole="tablist"
                accessibilityElementsHidden={small}
                importantForAccessibility={small ? "no-hide-descendants" : "auto"}
                pointerEvents={small ? "none" : "auto"}
                style={[styles.row, { width: full }, all]}
              >
                {tabs.map((tab) => {
                  const color = tab.current ? colors.accent : colors.ink;
                  return (
                    <Pressable
                      key={tab.key}
                      accessibilityRole="tab"
                      accessibilityLabel={tab.label}
                      accessibilityState={{ selected: tab.current }}
                      onPress={tab.onPress}
                      style={({ pressed }) => [styles.item, (tab.current || pressed) && { backgroundColor: colors.fill }]}
                    >
                      {tab.icon(color)}
                      <Text numberOfLines={1} style={[styles.label, { color }]}>
                        {tab.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </Animated.View>
              {small && current ? (
                <Animated.View style={[styles.collapsed, one]}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${current.label}, show all tabs`} onPress={expand} style={styles.round}>
                    {current.icon(colors.accent)}
                  </Pressable>
                </Animated.View>
              ) : null}
            </View>
          </Glass>
        </Animated.View>
        <Glass radius={SIZE / 2}>
          <Pressable accessibilityRole="button" accessibilityLabel="Search" onPress={onSearch} style={({ pressed }) => [styles.round, pressed && { opacity: 0.5 }]}>
            <SearchIcon color={colors.ink} size={26} />
          </Pressable>
        </Glass>
      </View>
    </Backdrop>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, minHeight: bars.tabs, alignItems: "center", justifyContent: "center", gap: 2 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
  floating: { position: "absolute", left: space.screen, right: space.screen, flexDirection: "row", justifyContent: "space-between" },
  fill: { height: SIZE },
  clip: { height: SIZE, borderRadius: SIZE / 2, overflow: "hidden" },
  row: { flexDirection: "row", height: SIZE, padding: space.tight },
  item: { flex: 1, alignItems: "center", justifyContent: "center", gap: 2, borderRadius: SIZE / 2 - space.tight },
  collapsed: { position: "absolute", left: 0, top: 0 },
  round: { width: SIZE, height: SIZE, alignItems: "center", justifyContent: "center" },
});
