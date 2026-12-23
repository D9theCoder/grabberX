import { router } from "expo-router";
import type { ReactNode } from "react";
import { ScrollView, StyleSheet } from "react-native";
import { NOTICE_SPACE, ProblemNotice } from "../ui/bars";
import type { Message } from "../ui/bars";
import { Header } from "../ui/header";
import { Screen, useTopSpace } from "../ui/screen";
import { useHideTabs, useTabSpace } from "../ui/tab-space";
import { space } from "../ui/theme";

/** A page opened from Settings, with a way back to it. */
export function SettingsPage({ title, message, children }: { title: string; message?: Message | null; children: ReactNode }) {
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  // Settings has no tab bar either.
  useHideTabs(true);
  return (
    <Screen
      keyboard
      header={<Header settings={false} title={title} back={{ label: "Settings", onPress: () => (router.canGoBack() ? router.back() : router.replace("/settings")) }} />}
      floating={<ProblemNotice message={message} />}
    >
      <ScrollView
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
