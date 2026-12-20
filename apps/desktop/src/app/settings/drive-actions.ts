"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { driveSettingsPatchSchema } from "@grabberx/shared/lib/drive";
import type { DriveSettings, DriveStatus } from "@grabberx/shared/lib/drive";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { attempt, refuse, succeed } from "@/app/attempt";
import { cancelDriveSignIn, saveDriveCredentials, signOutDrive, startDriveSignIn } from "@/server/drive/auth";
import { clearDriveCache } from "@/server/drive/cache";
import { applyDriveSettings, requestDriveSync } from "@/server/drive/commands";
import { parseRecoveryCode } from "@/server/drive/crypto";
import { getDriveEngine } from "@/server/drive/engine";
import { addDriveKey, createDriveKey, getDriveRecoveryCode, markDriveKeySaved, WRONG_RECOVERY_KEY } from "@/server/drive/keys";
import { saveDriveEncryption } from "@/server/drive/settings";
import { getAccountCard } from "@/server/gallery-media";
import { accountSite } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";

const credentialsSchema = z.object({
  clientId: z.string().trim().max(300),
  clientSecret: z.string().max(300).optional(),
});

const BAD_SETTING = "That Google Drive setting isn't valid.";

/** Drive's own errors are written for the user. */
function drive<T>(fallback: string, work: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  return attempt(fallback, work, (error) => (error instanceof Error && error.message ? error.message : fallback));
}

function revalidate(): void {
  revalidatePath("/settings");
  revalidatePath("/library");
}

const driveStatus = () => getDriveEngine().status();

export interface DriveSettingsSaveResult {
  settings: DriveSettings;
  status: DriveStatus;
}

export async function driveStatusAction(): Promise<DriveStatus | null> {
  try {
    return await driveStatus();
  } catch (error) {
    console.error("grabberX: could not read the Google Drive status.", error);
    return null;
  }
}

/** Each account's cover by folder, for the list of accounts to sync. One that can't be read simply has none. */
export async function driveAccountCoversAction(): Promise<Record<string, GalleryItem>> {
  const found = await Promise.all(
    (await listAccounts()).map(async ({ folder, site }) => {
      const card = await getAccountCard(folder, await accountSite(folder, site)).catch(() => null);
      return card?.covers[0] ? [[folder, card.covers[0]] as const] : [];
    }),
  );
  return Object.fromEntries(found.flat());
}

export async function saveDriveSettingsAction(input: unknown): Promise<ActionResult<DriveSettingsSaveResult>> {
  const parsed = driveSettingsPatchSchema.safeParse(input);
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? BAD_SETTING);
  return drive("Google Drive settings couldn't be saved.", async () => {
    const settings = await applyDriveSettings(parsed.data);
    const status = await driveStatus();
    revalidate();
    return succeed({ settings, status });
  });
}

export async function saveDriveCredentialsAction(input: unknown): Promise<ActionResult<DriveStatus>> {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "Those Google credentials aren't valid.");
  return drive("Google credentials couldn't be saved.", async () => {
    await saveDriveCredentials(parsed.data);
    const status = await driveStatus();
    revalidatePath("/settings");
    return succeed(status);
  });
}

export async function startDriveSignInAction(): Promise<ActionResult<{ authUrl: string; status: DriveStatus }>> {
  return drive("Google sign-in couldn't be started.", async () => {
    const { authUrl } = await startDriveSignIn(() => {
      void getDriveEngine().reload();
    });
    return succeed({ authUrl, status: await driveStatus() });
  });
}

export async function cancelDriveSignInAction(): Promise<ActionResult<DriveStatus>> {
  return drive("Sign-in couldn't be cancelled.", async () => {
    cancelDriveSignIn();
    return succeed(await driveStatus());
  });
}

/** Runs a change to the account or the encryption setup, then restarts the pass so it takes effect. */
function changeAndReload(change: () => Promise<unknown>, fallback: string): Promise<ActionResult<DriveStatus>> {
  return drive(fallback, async () => {
    await change();
    await getDriveEngine().reload();
    const status = await driveStatus();
    revalidate();
    return succeed(status);
  });
}

export async function signOutDriveAction(): Promise<ActionResult<DriveStatus>> {
  return changeAndReload(signOutDrive, "Could not sign out of Google Drive.");
}

export async function setDriveEncryptionAction(input: unknown): Promise<ActionResult<DriveSettingsSaveResult>> {
  const parsed = z.boolean().safeParse(input);
  if (!parsed.success) return refuse(BAD_SETTING);
  return drive("Encryption couldn't be changed.", async () => {
    const settings = await saveDriveEncryption(parsed.data);
    await getDriveEngine().reload();
    const status = await driveStatus();
    revalidatePath("/settings");
    return succeed({ settings, status });
  });
}

export async function createDriveKeyAction(): Promise<ActionResult<{ status: DriveStatus; recoveryCode: string }>> {
  const result = await changeAndReload(createDriveKey, "The encryption key couldn't be created.");
  if (!result.ok) return result;
  return drive("The recovery key couldn't be read.", async () =>
    succeed({ status: result.data, recoveryCode: await getDriveRecoveryCode() }),
  );
}

export async function addDriveKeyAction(input: unknown): Promise<ActionResult<DriveStatus>> {
  const parsed = z.string().max(200).safeParse(input);
  // A typo is the user's to fix, not something to log.
  if (!parsed.success || !parseRecoveryCode(parsed.data)) return refuse(WRONG_RECOVERY_KEY);
  return changeAndReload(() => addDriveKey(parsed.data), "The recovery key couldn't be added.");
}

export async function driveRecoveryKeyAction(): Promise<ActionResult<string>> {
  return drive("The recovery key couldn't be read.", async () => succeed(await getDriveRecoveryCode()));
}

/** Encrypted uploads wait for this (see the engine's `openPass`), so the pass starts again once it is saved. */
export async function markDriveKeySavedAction(): Promise<ActionResult<DriveStatus>> {
  return changeAndReload(markDriveKeySaved, "That couldn't be saved.");
}

/** Only starts it: Next runs actions one at a time, so waiting here would hold up the status and Pause until it is done. */
export async function syncDriveNowAction(): Promise<ActionResult<DriveStatus>> {
  return drive("Sync couldn't be started.", async () => {
    await requestDriveSync();
    return succeed(await driveStatus());
  });
}

export async function clearDriveCacheAction(): Promise<ActionResult<DriveStatus>> {
  return drive("The Drive cache couldn't be cleared.", async () => {
    await clearDriveCache();
    return succeed(await driveStatus());
  });
}
