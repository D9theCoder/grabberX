import { useLocalSearchParams } from "expo-router";
import { SettingsPage } from "../../../settings/page";
import { SettingsTabbed } from "../../../settings/screen";
import { isTab } from "../../../settings/choose-tab";
import { isPage, PAGE_NAMES, SectionContent } from "../../../settings/sections";
import type { PageId } from "../../../settings/sections";
import { useMessage } from "../../../ui/bars";

/** One section of Settings by its address: a tab in front of the others, or a page further in. */
export default function SectionScreen() {
  const { section } = useLocalSearchParams<{ section: string }>();
  return isPage(section) ? <Page id={section} /> : <SettingsTabbed first={isTab(section) ? section : undefined} />;
}

function Page({ id }: { id: PageId }) {
  const { message, say } = useMessage();
  return (
    <SettingsPage title={PAGE_NAMES[id]} from={id === "advanced" ? "Motion" : "Settings"} message={message}>
      <SectionContent id={id} say={say} />
    </SettingsPage>
  );
}
