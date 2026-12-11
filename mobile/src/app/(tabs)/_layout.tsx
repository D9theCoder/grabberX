import { router } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import type { ComponentProps, ReactNode } from "react";
import type { ImageSourcePropType } from "react-native";
import { ClockIcon, DownloadCircleIcon, PhotosIcon, StarIcon } from "../../ui/icons";
import { Portal } from "../../ui/portal";
import { TabBar } from "../../ui/tab-bar";
import { TabVisibility, useFloatingTabs, useTabsHidden } from "../../ui/tab-space";
import { useColors } from "../../ui/theme";

const TABS: Record<string, { label: string; icon: (color: string) => ReactNode; image: ImageSourcePropType }> = {
  "(library)": {
    label: "Library",
    icon: (color) => <PhotosIcon color={color} />,
    image: require("../../../assets/tabs/library.png"),
  },
  favorites: { label: "Favorites", icon: (color) => <StarIcon color={color} />, image: require("../../../assets/tabs/favorites.png") },
  download: { label: "Download", icon: (color) => <DownloadCircleIcon color={color} />, image: require("../../../assets/tabs/download.png") },
  history: { label: "History", icon: (color) => <ClockIcon color={color} />, image: require("../../../assets/tabs/history.png") },
};

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

function Bar({ state, emitter, navigateToTab }: BarProps) {
  const hidden = useTabsHidden();
  const { small, expand } = useFloatingTabs();
  const tabs = state.routes.flatMap((route, index) => {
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
  });
  // Drawn over the whole app, so its glass can show the screen behind it.
  return (
    <Portal>
      <TabBar
        tabs={tabs}
        hidden={hidden}
        small={small}
        onExpand={expand}
        searching={state.routes[state.index]?.name === "search"}
        onSearch={() => router.navigate("/search")}
      />
    </Portal>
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
        {/* Not one of the tabs: Liquid Glass opens it from its search button. */}
        <Tabs.Screen name="search" />
      </Tabs>
    </TabVisibility>
  );
}
