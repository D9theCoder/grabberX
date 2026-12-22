import "server-only";
import { describeDriveAccount, describeDriveStatus, DRIVE_UPLOADS_MAX, driveSyncView } from "@grabberx/shared/lib/drive";
import type { DriveSettings, DriveSettingsPatch, PhoneDrive } from "@grabberx/shared/lib/drive";
import { pruneDriveCache } from "@/server/drive/cache";
import { keepDriveAccountsNow } from "@/server/drive/keep";
import { getDriveEngine } from "@/server/drive/engine";
import { getDriveSettings, isDriveEnabled, saveDriveSettings } from "@/server/drive/settings";
import { listAccounts } from "@/server/library";

/** A change to the Drive settings, from the desktop or a paired phone. */
export async function applyDriveSettings(patch: DriveSettingsPatch): Promise<DriveSettings> {
  const settings = await saveDriveSettings(patch);
  // An account no longer kept counts toward the limit from now on.
  if (patch.cacheLimitMB !== undefined || patch.keepOnPc !== undefined) await pruneDriveCache(settings.cacheLimitMB * 1024 * 1024);
  await getDriveEngine().reload();
  if (patch.keepOnPc !== undefined || patch.enabled !== undefined) void keepDriveAccountsNow();
  return settings;
}

/** Starts a pass without waiting for it: uploading can take hours, far longer than a phone waits for an answer. */
export async function requestDriveSync(): Promise<void> {
  if (!(await isDriveEnabled())) return;
  void getDriveEngine()
    .syncNow()
    .catch((error: unknown) => console.error("grabberX: Google Drive sync failed.", error));
}

/** Like the desktop page, this leaves the engine alone while Drive is off. */
export async function phoneDriveView(): Promise<PhoneDrive> {
  const settings = await getDriveSettings();
  const base = {
    enabled: settings.enabled,
    cacheLimitMB: settings.cacheLimitMB,
    uploadConcurrency: settings.uploadConcurrency,
    uploadsMax: DRIVE_UPLOADS_MAX,
    paused: settings.paused,
  };
  if (!settings.enabled) {
    return { ...base, signedIn: false, email: null, cacheBytes: 0, headline: "Google Drive sync is off.", detail: null, accounts: [] };
  }

  const status = await getDriveEngine().status();
  const signedIn = status.auth.connected && !status.auth.expired;
  const { encryption } = status;
  let text: { headline: string; detail: string | null };
  let sync = driveSyncView(status);
  if (!signedIn) {
    text = {
      headline: status.auth.expired ? "Google sign-in expired." : "Not signed in to Google Drive.",
      detail: "Sign in on the PC, in Settings → Drive.",
    };
  } else if (encryption.on && !encryption.keyId) {
    // Keys, like signing in, are only ever handled on the PC.
    text = { headline: "Uploads are waiting for an encryption key.", detail: "Set it up on the PC, in Settings → Drive." };
  } else if (encryption.on && !encryption.saved) {
    text = { headline: "Uploads are waiting for the recovery key to be saved.", detail: "Save it on the PC, in Settings → Drive." };
  } else if (encryption.lockedFolders > 0) {
    text = { headline: "Some files on Drive need another key.", detail: "Add it on the PC, in Settings → Drive." };
  } else {
    text = describeDriveStatus(status);
  }
  // Where the phone is told something else than this PC's own page, that stands in the newer view too.
  if (text.headline !== describeDriveStatus(status).headline) sync = { ...sync, ...text, failed: false, activity: null, progress: null };

  const selected = new Set(settings.accounts.map((name) => name.toLowerCase()));
  const byKey = new Map(status.accounts.map((account) => [account.account.toLowerCase(), account]));
  const folders = new Map<string, string>();
  const local = (await listAccounts()).filter((account) => !account.remote).map((account) => account.folder);
  for (const folder of [...local, ...status.accounts.map((account) => account.account)]) {
    if (!folders.has(folder.toLowerCase())) folders.set(folder.toLowerCase(), folder);
  }

  return {
    ...base,
    signedIn,
    email: status.auth.email ?? null,
    cacheBytes: status.cacheBytes,
    ...text,
    sync,
    accounts: [...folders]
      .sort(([, a], [, b]) => a.localeCompare(b))
      .map(([key, folder]) => ({
        folder,
        selected: selected.has(key),
        summary: describeDriveAccount(byKey.get(key), selected.has(key)),
      })),
  };
}
