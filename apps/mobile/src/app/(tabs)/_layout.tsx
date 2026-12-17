import { router } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { useEffect } from "react";
import type { ComponentProps, ReactNode } from "react";
import { FirstFileWatch } from "../../gallery/first-file-watch";
import { useShare } from "../../state/share";
import { DetachedFrame, DetachedNotice } from "../../ui/detached";
import { ClockIcon, DownloadCircleIcon, PhotosIcon, StarIcon } from "../../ui/icons";
import { Portal } from "../../ui/portal";
import { TabBar } from "../../ui/tab-bar";
import { TabVisibility, useFloatingTabs, useTabsHidden } from "../../ui/tab-space";
import { useColors } from "../../ui/theme";

const TABS: Record<string, { label: string; icon: (color: string) => ReactNode }> = {
  "(library)": { label: "Library", icon: (color) => <PhotosIcon color={color} /> },
  favorites: { label: "Favorites", icon: (color) => <StarIcon color={color} /> },
  download: { label: "Download", icon: (color) => <DownloadCircleIcon color={color} /> },
  history: { label: "History", icon: (color) => <ClockIcon color={color} /> },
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
  // What another app shared goes to the Download form. These tabs exist only once the phone is paired.
  const shared = useShare();
  useEffect(() => {
    if (shared !== null) router.navigate("/download");
  }, [shared]);
  return (
    <TabVisibility>
      <FirstFileWatch />
      <DetachedFrame>
        <Tabs tabBar={(props) => <Bar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.paper } }}>
          <Tabs.Screen name="(library)" />
          <Tabs.Screen name="favorites" />
          <Tabs.Screen name="download" />
          <Tabs.Screen name="history" />
          {/* Not one of the tabs: Liquid Glass opens it from its search circle, the other looks from the bar's last button. */}
          <Tabs.Screen name="search" />
        </Tabs>
        <DetachedNotice />
      </DetachedFrame>
    </TabVisibility>
  );
}
