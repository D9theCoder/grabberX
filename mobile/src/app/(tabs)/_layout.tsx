import { router } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import type { ComponentProps, ReactNode } from "react";
import { ClockIcon, DownloadIcon, PhotosIcon, StarIcon } from "../../ui/icons";
import { TabBar } from "../../ui/tab-bar";
import { TabVisibility, useTabsHidden } from "../../ui/tab-space";
import { useColors } from "../../ui/theme";

const TABS: Record<string, { label: string; icon: (color: string) => ReactNode }> = {
  "(library)": { label: "Library", icon: (color) => <PhotosIcon color={color} /> },
  favorites: { label: "Favorites", icon: (color) => <StarIcon color={color} /> },
  download: { label: "Download", icon: (color) => <DownloadIcon color={color} /> },
  history: { label: "History", icon: (color) => <ClockIcon color={color} /> },
};

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

function Bar({ state, emitter, navigateToTab }: BarProps) {
  if (useTabsHidden()) return null;
  return (
    <TabBar
      onSearch={() => router.navigate("/search")}
      tabs={state.routes.flatMap((route, index) => {
        const tab = TABS[route.name];
        if (!tab) return [];
        const current = state.index === index;
        return [
          {
            key: route.key,
            ...tab,
            current,
            // Pressing the tab in front takes its screens back to the first one.
            onPress: () => {
              const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
              if (!current && !event.defaultPrevented) navigateToTab(route.key);
            },
          },
        ];
      })}
    />
  );
}

export default function TabsLayout() {
  const colors = useColors();
  return (
    <TabVisibility>
      <Tabs tabBar={(props) => <Bar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.paper } }}>
        <Tabs.Screen name="(library)" />
        <Tabs.Screen name="favorites" />
        <Tabs.Screen name="download" />
        <Tabs.Screen name="history" />
        {/* Not one of the tabs: Liquid Glass opens it from the round button beside them. */}
        <Tabs.Screen name="search" />
      </Tabs>
    </TabVisibility>
  );
}
