import { TabBar as GlassTabBar } from "@onlymoein/liquidglass-native";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { ImageSourcePropType } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLook } from "./look";
import { BASE, PressScale } from "./motion";
import { Text } from "./text";
import { bars, useColors } from "./theme";

export interface Tab {
  key: string;
  label: string;
  icon: (color: string) => ReactNode;
  /** The same drawing as `icon` as a picture, which is what the glass bar takes. */
  image: ImageSourcePropType;
  current: boolean;
  onPress: () => void;
}

const SEARCH = require("../../assets/tabs/search.png") as ImageSourcePropType;

/** It lies over the screens and slides off the bottom while a selection needs the room. */
export function TabBar({
  tabs,
  hidden,
  small,
  searching,
  onExpand,
  onSearch,
}: {
  tabs: Tab[];
  hidden: boolean;
  /** The glass bar has shrunk out of the way of a scroll. */
  small: boolean;
  searching: boolean;
  onExpand: () => void;
  onSearch: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { glass, glassSettings } = useLook();
  const [height, setHeight] = useState(bars.tabs + insets.bottom);
  const away = useSharedValue(hidden ? 1 : 0);
  useEffect(() => {
    away.value = withTiming(hidden ? 1 : 0, BASE);
  }, [hidden, away]);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateY: away.value * (height + 8) }] }));

  return (
    <Animated.View
      style={[styles.dock, slide]}
      pointerEvents={hidden ? "none" : "box-none"}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
    >
      {glass ? (
        <GlassTabBar
          items={[
            ...tabs.map((tab) => ({ value: tab.key, label: tab.label, icon: tab.image })),
            { value: "search", label: "Search", icon: SEARCH },
          ]}
          value={searching ? "search" : (tabs.find((tab) => tab.current)?.key ?? null)}
          onValueChange={(value) => (value === "search" ? onSearch() : tabs.find((tab) => tab.key === value)?.onPress())}
          tint={glassSettings.tabColor ?? colors.accent}
          fontFamily="Inter"
          minimized={small && glassSettings.shrinkTabs}
          onExpand={onExpand}
        />
      ) : (
        <View
          accessibilityRole="tablist"
          style={[styles.bar, { backgroundColor: colors.paper, borderTopColor: colors.line, paddingBottom: insets.bottom }]}
        >
          {tabs.map((tab) => {
            const color = tab.current ? colors.accent : colors.ink2;
            return (
              <PressScale
                key={tab.key}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: tab.current }}
                to={0.94}
                dim={0.6}
                onPress={tab.onPress}
                style={styles.tab}
              >
                {tab.icon(color)}
                <Text style={[styles.label, { color }]}>{tab.label}</Text>
              </PressScale>
            );
          })}
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bar: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, minHeight: bars.tabs, alignItems: "center", justifyContent: "center", gap: 2 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
});
