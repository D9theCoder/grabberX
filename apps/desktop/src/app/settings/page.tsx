import { DriveSettingsForm } from "@/components/drive-settings-form";
import { MobileAccessForm } from "@/components/mobile-access-form";
import { SettingsForm } from "@/components/settings-form";
import { StorageSettings } from "@/components/storage-settings";
import { SmoothSettingsForm } from "@/components/smooth-settings-form";
import type { DriveStatus } from "@grabberx/shared/lib/drive";
import { settingsTabOf } from "@/lib/settings-tabs";
import { inDesktopShell } from "@/server/desktop-shell";
import { getDriveEngine } from "@/server/drive/engine";
import { getDriveKeyStatus } from "@/server/drive/keys";
import { getDriveSettings } from "@/server/drive/settings";
import { appVersion } from "@/server/env";
import { installedVersion } from "@/server/gallery-dl";
import { listAccounts } from "@/server/library";
import { getMobileStatus } from "@/server/mobile/service";
import { getOfflineEngine } from "@/server/offline/engine";
import { getOfflineSettings } from "@/server/offline/settings";
import { aiEngineReady } from "@/server/smooth/ai-runtime";
import { getCacheSettings } from "@/server/smooth/cache";
import { lsfgStatus } from "@/server/smooth/lsfg";
import { smoothLibrary } from "@/server/smooth/overview";
import { getSmoothSettings } from "@/server/smooth/settings";
import { smoothToolsDir } from "@/server/smooth/stream";
import { getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

function disabledDriveStatus(cacheLimitMB: number): DriveStatus {
  return {
    enabled: false,
    paused: false,
    state: "disabled",
    auth: { connected: false, expired: false, hasClientId: false, hasClientSecret: false, signingIn: false },
    encryption: { on: true, keyId: null, saved: false, error: null, lockedFolders: 0 },
    working: null,
    accounts: [],
    cacheBytes: 0,
    cacheLimitMB,
    lastSyncedAt: null,
    retryAt: null,
    error: null,
  };
}

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const { tab } = await searchParams;
  const [desktop, settings, mobile, offline, drive, accounts, smooth, smoothCache, smoothVideos] = await Promise.all([
    inDesktopShell(),
    getSettings(),
    getMobileStatus(),
    getOfflineSettings(),
    getDriveSettings(),
    listAccounts(),
    getSmoothSettings(),
    getCacheSettings(),
    smoothLibrary(),
  ]);
  const offlineStatus = getOfflineEngine()
    .status()
    .catch((error: unknown) => {
      console.error("grabberX: could not read the offline status.", error);
      return null;
    });
  // When Drive sync is off, never instantiate the Drive engine or touch Drive state.
  const driveStatus: Promise<DriveStatus | null> = drive.enabled
    ? getDriveEngine()
        .status()
        .catch((error: unknown) => {
          console.error("grabberX: could not read the Google Drive status.", error);
          return null;
        })
    : Promise.resolve(disabledDriveStatus(drive.cacheLimitMB));
  const driveKey = drive.enabled ? await getDriveKeyStatus() : { keyId: null, saved: false, error: null };
  // Streamed rather than asked for by an action: Next runs actions one at a time, and a save would wait behind it.
  const galleryDlVersion = installedVersion(settings.galleryDlPath).catch(() => null);
  const accountNames = accounts.filter((account) => !account.remote).map((account) => account.folder);

  return (
    <main className="pb-12">
      <SettingsForm
        desktop={desktop}
        initialTab={settingsTabOf(tab)}
        initial={settings}
        appVersion={appVersion()}
        versionPromise={galleryDlVersion}
        mobileSlot={<MobileAccessForm initial={mobile} />}
        motionSlot={
          <SmoothSettingsForm
            initial={smooth}
            available={smoothToolsDir() !== null}
            initialLsfg={lsfgStatus(smooth.lsfgDll)}
            initialCache={smoothCache}
            initialLibrary={smoothVideos}
            aiInstalled={aiEngineReady()}
          />
        }
        storageSlot={
          <StorageSettings
            limits={{
              phoneCopies: offline.pcCacheMB,
              driveCache: drive.cacheLimitMB,
              thumbs: settings.thumbCacheMB,
              smooth: Math.round(smoothCache.limitGB * 1024),
            }}
            offline={{ initial: offline, statusPromise: offlineStatus, availableAccounts: accountNames }}
          />
        }
        driveSlot={
          <DriveSettingsForm
            initial={drive}
            initialKey={driveKey}
            statusPromise={driveStatus}
            availableAccounts={accountNames}
            driveOnlyAccounts={accounts.filter((account) => account.remote).map((account) => account.folder)}
          />
        }
      />
    </main>
  );
}
