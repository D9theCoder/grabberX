import { router, useIsFocused, usePathname } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { useEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { offlineMove } from "../../core/connectivity";
import { FirstFileWatch } from "../../gallery/first-file-watch";
import { useLibrary } from "../../state/library-context";
import { useShare } from "../../state/share";
import { useAppCovered } from "../../state/viewing";
import { ClockIcon, DownloadCircleIcon, OfflineIcon, PhotosIcon, StarIcon } from "../../ui/icons";
import { tabScreen } from "../../ui/held-screens";
import { Portal } from "../../ui/portal";
import { TabBar } from "../../ui/tab-bar";
import { useFloatingTabs, useTabsHidden } from "../../ui/tab-space";
import { useColors } from "../../ui/theme";

const TABS: Record<string, { label: string; icon: (color: string) => ReactNode }> = {
  "(library)": { label: "Library", icon: (color) => <PhotosIcon color={color} /> },
  favorites: { label: "Favorites", icon: (color) => <StarIcon color={color} /> },
  download: { label: "Download", icon: (color) => <DownloadCircleIcon color={color} /> },
  offline: { label: "Offline", icon: (color) => <OfflineIcon color={color} /> },
  history: { label: "History", icon: (color) => <ClockIcon color={color} /> },
};

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

function Bar({ state, emitter, navigateToTab }: BarProps) {
  const hidden = useTabsHidden();
  const { small, expand } = useFloatingTabs();
  const { offline } = useLibrary();
  // The two share one place: there is nothing to download without a connection, and no need for Offline with one.
  const out = offline ? "download" : "offline";
  const front = state.routes[state.index]!;
  /**
   * The tab that was pressed, until its screen is in front. The bar answers in the next frame, as the screen takes several to
   * be drawn and attached, and both used to come together.
   */
  const [going, setGoing] = useState<{ to: string; from: string } | null>(null);
  if (going && going.from !== front.key) setGoing(null);
  const next = useRef(0);
  useEffect(() => () => cancelAnimationFrame(next.current), []);
  const go = (to: string, open: () => void) => {
    cancelAnimationFrame(next.current);
    setGoing({ to, from: front.key });
    next.current = requestAnimationFrame(open);
  };
  const shown = going?.to ?? front.name;
  const tabs = state.routes.flatMap((route) => {
    const tab = TABS[route.name];
    if (!tab || route.name === out) return [];
    return [
      {
        key: route.key,
        ...tab,
        current: shown === route.name,
        // Pressing the tab in front takes its screens back to the first one.
        onPress: () => {
          const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
          if (event.defaultPrevented) return;
          if (route.key !== front.key) go(route.name, () => navigateToTab(route.key));
          // Back to the tab in front, before the one pressed a moment ago has opened.
          else if (going) {
            cancelAnimationFrame(next.current);
            setGoing(null);
          }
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
        searching={shown === "search"}
        onSearch={() => (front.name === "search" ? router.navigate("/search") : go("search", () => router.navigate("/search")))}
      />
    </Portal>
  );
}

/** Opens Offline when the connection goes and the Library when it is back, once nothing covers the app. */
function useOfflineTab() {
  const { offline } = useLibrary();
  const path = usePathname();
  // Settings lies over the tabs. Moving them would close it, and leave the person somewhere else than they came from.
  const front = useIsFocused();
  const covered = useAppCovered() || !front;
  const was = useRef(false);
  useEffect(() => {
    if (covered) return;
    const to = offlineMove({ offline, was: was.current, path });
    was.current = offline;
    if (to) router.navigate(to);
  }, [offline, path, covered]);
}

export default function TabsLayout() {
  const colors = useColors();
  // What another app shared goes to the Download form, and Settings over it closes. These tabs exist only once the phone is paired.
  const shared = useShare();
  useEffect(() => {
    if (shared !== null) router.dismissTo("/download");
  }, [shared]);
  useOfflineTab();
  return (
    <>
      <FirstFileWatch />
      <Tabs tabBar={(props) => <Bar {...props} />} screenLayout={tabScreen} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.paper } }}>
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
