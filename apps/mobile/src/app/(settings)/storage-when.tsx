import { WhenSettings } from "../../settings/offline-settings";
import { SettingsPage } from "../../settings/page";

/** Settings → Storage → When to save. */
export default function StorageWhenScreen() {
  return (
    <SettingsPage title="When to save" from="Storage">
      <WhenSettings />
    </SettingsPage>
  );
}
