import { KeptSettings } from "../../settings/offline-settings";
import { SettingsPage } from "../../settings/page";

/** Settings → Storage → Kept files. */
export default function StorageKeptScreen() {
  return (
    <SettingsPage title="Kept files" from="Back">
      <KeptSettings />
    </SettingsPage>
  );
}
