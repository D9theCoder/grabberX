import { MobileAccessForm } from "@/components/mobile-access-form";
import { OfflineSettingsForm } from "@/components/offline-settings-form";
import { SettingsForm } from "@/components/settings-form";
import { settingsTabOf } from "@/lib/settings-tabs";
import { inDesktopShell } from "@/server/desktop-shell";
import { appVersion } from "@/server/env";
import { installedVersion } from "@/server/gallery-dl";
import { listAccounts } from "@/server/library";
import { getMobileStatus } from "@/server/mobile/service";
import { getOfflineEngine } from "@/server/offline/engine";
import { getOfflineSettings } from "@/server/offline/settings";
import { getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const { tab } = await searchParams;
  const [desktop, settings, mobile, offline, accounts] = await Promise.all([
    inDesktopShell(),
    getSettings(),
    getMobileStatus(),
    getOfflineSettings(),
    listAccounts(),
  ]);
  const offlineStatus = getOfflineEngine()
    .status()
    .catch((error: unknown) => {
      console.error("grabberX: could not read the offline status.", error);
      return null;
    });
  // Streamed rather than asked for by an action: Next runs actions one at a time, and a save would wait behind it.
  const galleryDlVersion = installedVersion(settings.galleryDlPath).catch(() => null);

  return (
    <main className="pb-12">
      <SettingsForm
        desktop={desktop}
        initialTab={settingsTabOf(tab)}
        initial={settings}
        appVersion={appVersion()}
        versionPromise={galleryDlVersion}
        mobileSlot={<MobileAccessForm initial={mobile} />}
        offlineSlot={
          <OfflineSettingsForm
            initial={offline}
            statusPromise={offlineStatus}
            availableAccounts={accounts.map((account) => account.folder)}
          />
        }
      />
    </main>
  );
}
