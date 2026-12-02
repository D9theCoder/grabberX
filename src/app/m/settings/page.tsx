import { PhoneSettingsScreen } from "@/components/mobile/phone/settings-screen";
import { getOfflineSettings } from "@/server/offline/settings";
import { getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

/** Read-only here: only the settings a phone may change are sent to it, never a path on the PC. */
export default async function PhoneSettingsPage() {
  const [settings, offline] = await Promise.all([getSettings(), getOfflineSettings()]);
  return (
    <PhoneSettingsScreen
      settings={{
        cookies: settings.cookies,
        defaultMedia: settings.defaultMedia,
        historyRetention: settings.historyRetention,
        concurrency: settings.concurrency,
        schedule: settings.schedule,
      }}
      offline={{
        enabled: offline.enabled,
        quality: offline.quality,
        phoneBudgetMB: offline.phoneBudgetMB,
        pcCacheMB: offline.pcCacheMB,
        onlyWhenPluggedIn: offline.onlyWhenPluggedIn,
      }}
    />
  );
}
