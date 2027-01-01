/** Settings: its sections as tabs at the bottom, one tap apart. */
import { router } from "expo-router";
import { Activity, memo, useCallback, useDeferredValue, useEffect, useRef, useState } from "react";
import { Keyboard, ScrollView, StyleSheet, View } from "react-native";
import { canSmooth } from "../../modules/smooth-motion";
import { useSettled } from "../ui/apple-stack";
import { useBarScroll } from "../ui/bar-title";
import { NOTICE_SPACE, ProblemNotice, useMessage } from "../ui/bars";
import { settingsBackLabel } from "../ui/go";
import { Header } from "../ui/header";
import { CloudIcon, DiskIcon, DownloadCircleIcon, PhoneIcon, SettingsIcon, SmoothIcon } from "../ui/icons";
import { Screen, useTopSpace } from "../ui/screen";
import { useHideTabs, useTabSpace } from "../ui/tab-space";
import { space } from "../ui/theme";
import { ChooseTab } from "./choose-tab";
import type { TabId } from "./choose-tab";
import { SectionContent } from "./sections";
import { SettingsTabs } from "./tabs";
import type { SettingsTab } from "./tabs";

/** The PC's tabs, in its order. */
const ALL_TABS: ReadonlyArray<SettingsTab<TabId>> = [
  { id: "general", label: "General", Icon: SettingsIcon },
  { id: "downloads", label: "Downloads", Icon: DownloadCircleIcon },
  { id: "motion", label: "Motion", Icon: SmoothIcon },
  { id: "phone", label: "Phone", Icon: PhoneIcon },
  { id: "storage", label: "Storage", Icon: DiskIcon },
  { id: "drive", label: "Drive", Icon: CloudIcon },
];
const TABS = ALL_TABS.filter((tab) => tab.id !== "motion" || canSmooth);

let lastTab: TabId = "general";

type Say = ReturnType<typeof useMessage>["say"];

/** `first` is for a link to one section. Without it Settings opens where it was left. */
export function SettingsTabbed({ first }: { first?: TabId }) {
  const [chosen, setChosen] = useState<TabId>(first ?? lastTab);
  // The lens moves with the press. The section follows as soon as it is ready, without holding the lens up.
  const section = useDeferredValue(chosen);
  const { message, say } = useMessage();
  const [backLabel] = useState(settingsBackLabel);
  // The long parts are built once the slide into the screen is over.
  const settled = useSettled();
  useHideTabs(true);

  const choose = useCallback((next: TabId) => {
    // Leaves a field being typed in, so it is saved.
    Keyboard.dismiss();
    lastTab = next;
    setChosen(next);
  }, []);

  return (
    <Screen
      keyboard
      header={<Header title="Settings" back={{ label: backLabel, onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }} />}
      floating={
        <>
          <Bar tabs={TABS} current={chosen} onChange={choose} />
          <ProblemNotice message={message} />
        </>
      }
    >
      <ChooseTab value={choose}>
        <Panels section={section} all={settled} say={say} />
      </ChooseTab>
    </Screen>
  );
}

const Bar = memo(SettingsTabs<TabId>);

/** The sections out of sight are built once nothing else goes on, and keep their place and what is half typed in them. */
const Panels = memo(function Panels({ section, all, say }: { section: TabId; all: boolean; say: Say }) {
  return (
    <View style={styles.fill}>
      {TABS.map(({ id }) =>
        all || id === section ? (
          <Activity key={id} mode={id === section ? "visible" : "hidden"}>
            <Panel id={id} say={say} />
          </Activity>
        ) : null,
      )}
    </View>
  );
});

const Panel = memo(function Panel({ id, say }: { id: TabId; say: Say }) {
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const under = useBarScroll();
  const y = useRef(0);
  // Runs each time the section comes to the front: the bar learns what lies under it now.
  useEffect(() => under?.(y.current), [under]);
  return (
    <ScrollView
      style={styles.fill}
      onScroll={(event) => {
        y.current = event.nativeEvent.contentOffset.y;
        under?.(y.current);
      }}
      scrollEventThrottle={16}
      contentContainerStyle={[styles.page, { paddingTop: top + space.medium, paddingBottom: tabSpace + NOTICE_SPACE }]}
      keyboardShouldPersistTaps="handled"
    >
      <SectionContent id={id} say={say} />
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { paddingHorizontal: space.screen, gap: space.section },
});
