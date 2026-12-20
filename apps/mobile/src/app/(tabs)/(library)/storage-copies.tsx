import { useState } from "react";
import { OfflineSheet } from "../../../gallery/offline-sheet";
import { CopiesSettings } from "../../../settings/offline-settings";
import { SettingsPage } from "../../../settings/page";
import { usePcSettings } from "../../../settings/pc-settings";
import { Group, Row } from "../../../ui/group";

/** Settings → Storage → Copies made by the PC. */
export default function StorageCopiesScreen() {
  const form = usePcSettings();
  const [sheet, setSheet] = useState(false);
  const offline = form.shown?.offline;
  return (
    <SettingsPage title="Copies made by the PC">
      <Group>
        <Row label="On this phone" hint="How far saving them is, and Pause." onPress={() => setSheet(true)} />
      </Group>
      {form.viewOnly}
      {offline ? (
        <CopiesSettings
          offline={offline}
          locked={form.locked}
          status={form.statusOf("offline")}
          save={(patch) => form.save("offline", { offline: patch })}
          saveNumber={(raw, patch) => form.saveNumber("offline", raw, (value) => ({ offline: patch(value) }))}
          retry={() => form.save("offline", { offlineAction: "offline.retry" }, "Trying them again")}
        />
      ) : (
        form.unread
      )}
      <OfflineSheet open={sheet} onClose={() => setSheet(false)} />
    </SettingsPage>
  );
}
