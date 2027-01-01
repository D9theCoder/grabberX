import { SettingsPage } from "../../settings/page";
import { ProcessedVideos } from "../../settings/processed-videos";

/** Every processed video; Motion lists only the first few. */
export default function ProcessedScreen() {
  return (
    <SettingsPage title="Processed videos" from="Motion">
      <ProcessedVideos />
    </SettingsPage>
  );
}
