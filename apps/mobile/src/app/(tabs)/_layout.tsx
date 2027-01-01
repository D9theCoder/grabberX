import { router, useIsFocused, usePathname } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { useEffect, useRef } from "react";
import type { ComponentProps, ReactNode } from "react";
import { offlineMove } from "../../core/connectivity";
import { FirstFileWatch } from "../../gallery/first-file-watch";
import { useLibrary } from "../../state/library-context";
import { useShare } from "../../state/share";
import { useAppCovered } from "../../state/viewing";
import { ClockIcon, DownloadCircleIcon, PhotosIcon, StarIcon } from "../../ui/icons";
import { tabScreen } from "../../ui/held-screens";
import { Portal } from "../../ui/portal";
import { TabBar } from "../../ui/tab-bar";
import { useFloatingTabs, useTabsHidden } from "../../ui/tab-space";
import { useColors } from "../../ui/theme";

const TABS: Record<string, { label: string; icon: (color: string) => ReactNode }> = {
  "(library)": { label: "Library", icon: (color) => <PhotosIcon color={color} /> },
  favorites: { label: "Favorites", icon: (color) => <StarIcon color={color} /> },
  download: { label: "Download", icon: (color) => <DownloadCircleIcon color={color} /> },
  history: { label: "History", icon: (color) => <ClockIcon color={color} /> },
};

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

function Bar({ state, emitter, navigateToTab, front }: BarProps & { front: boolean }) {
  const { offline } = useLibrary();
  const hidden = useTabsHidden();
  const { small, expand } = useFloatingTabs();
  // Settings lies over the tabs with the bar in view, so choosing a tab first takes that away and leaves each tab as it was.
  const uncover = () => {
    if (!front) router.dismissAll();
  };
  const shown = state.routes[state.index]!;
  const tabs = state.routes.flatMap((named) => {
    const tab = TABS[named.name];
    if (!tab) return [];
    // What this phone holds is the Library with its Offline tag on.
    const route = named.name === "(library)" && shown.name === "offline" ? shown : named;
    const current = route === shown;
    return [
      {
        key: route.key,
        ...tab,
        current,
        dim: named.name === "download" && offline,
        // Pressing the tab in front takes its screens back to the first one.
        onPress: () => {
          uncover();
          if (current && !front) return;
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
        onSearch={() => {
          uncover();
          router.navigate("/search");
        }}
      />
    </Portal>
  );
}

/** Turns the Library's Offline tag with the connection, once nothing covers the app. */
function useOfflineTab(share: string | null) {
  const { offline } = useLibrary();
  const path = usePathname();
  // Settings lies over the tabs. Moving them would close it, and leave the person somewhere else than they came from.
  const front = useIsFocused();
  const covered = useAppCovered() || !front;
  const was = useRef(false);
  /** What another app shared is on its way to Download, or in its form until that is left. The form takes it at once. */
  const shared = useRef<"no" | "coming" | "there">("no");
  if (share !== null && shared.current === "no") shared.current = "coming";
  useEffect(() => {
    if (covered) return;
    if (shared.current !== "no" && path === "/download") shared.current = "there";
    else if (shared.current === "there") shared.current = share === null ? "no" : "coming";
    const to = offlineMove({ offline, was: was.current, path, shared: shared.current !== "no" });
    was.current = offline;
    if (to) router.navigate(to);
  }, [offline, path, covered, share]);
}

export default function TabsLayout() {
  const colors = useColors();
  // What another app shared goes to the Download form, and Settings over it closes. These tabs exist only once the phone is paired.
  const shared = useShare();
  useEffect(() => {
    if (shared !== null) router.dismissTo("/download");
  }, [shared]);
  useOfflineTab(shared);
  const front = useIsFocused();
  return (
    <>
      <FirstFileWatch />
      <Tabs tabBar={(props) => <Bar {...props} front={front} />} screenLayout={tabScreen} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.paper } }}>
        <Tabs.Screen name="(library)" />
        <Tabs.Screen name="favorites" />
        <Tabs.Screen name="download" />
        <Tabs.Screen name="offline" />
        <Tabs.Screen name="history" />
        {/* Not one of the tabs: Liquid Glass opens it from its search circle, the other looks from the bar's last button.
            It always opens on its field, not on an account found earlier. */}
        <Tabs.Screen name="search" options={{ popToTopOnBlur: true }} />
      </Tabs>
    </>
  );
}
