import { router } from "expo-router";
import { ScrollView, StyleSheet } from "react-native";
import { ProcessedVideos } from "../../../settings/processed-videos";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Header } from "../../../ui/header";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useHideTabs, useTabSpace } from "../../../ui/tab-space";
import { space } from "../../../ui/theme";

/** Every processed video; Settings lists only the first few. */
export default function ProcessedScreen() {
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  // It is opened from Settings, which has no tab bar either.
  useHideTabs(true);
  return (
    <Screen
      header={<Header settings={false} title="Processed videos" back={{ label: "Settings", onPress: () => (router.canGoBack() ? router.back() : router.replace("/settings")) }} />}
      floating={<ProblemNotice />}
    >
      <ScrollView contentContainerStyle={[styles.page, { paddingTop: top + space.medium, paddingBottom: tabSpace + NOTICE_SPACE }]}>
        <ProcessedVideos />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
});
