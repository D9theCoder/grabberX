import { router } from "expo-router";
import type { ReactNode } from "react";
import { ScrollView, StyleSheet } from "react-native";
import { useBarScroll } from "../ui/bar-title";
import { NOTICE_SPACE, ProblemNotice } from "../ui/bars";
import type { Message } from "../ui/bars";
import { Header } from "../ui/header";
import { Screen, useTopSpace } from "../ui/screen";
import { useHideTabs, useTabSpace } from "../ui/tab-space";
import { space } from "../ui/theme";

/** A page over the tabs: a small title in the bar and groups below. `from` names what it was opened from. */
export function SettingsPage({
  title,
  from = "Settings",
  onBack = () => (router.canGoBack() ? router.back() : router.replace("/settings")),
  message,
  children,
}: {
  title: string;
  from?: string;
  onBack?: () => void;
  message?: Message | null;
  children: ReactNode;
}) {
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const under = useBarScroll();
  useHideTabs(true);
  return (
    <Screen
      keyboard
      header={<Header title={title} back={{ label: from, onPress: onBack }} />}
      floating={<ProblemNotice message={message} />}
    >
      <ScrollView
        onScroll={(event) => under?.(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
        contentContainerStyle={[styles.page, { paddingTop: top + space.medium, paddingBottom: tabSpace + NOTICE_SPACE }]}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
});
