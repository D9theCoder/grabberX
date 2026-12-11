"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { driveSettingsPatchSchema } from "@/lib/drive";
import type { DriveSettings, DriveStatus } from "@/lib/drive";
import type { ActionResult } from "@/lib/spec";
import {
  cancelDriveSignIn,
  saveDriveCredentials,
  signOutDrive,
  startDriveSignIn,
} from "@/server/drive/auth";
import { clearDriveCache, pruneDriveCache } from "@/server/drive/cache";
import { getDriveEngine } from "@/server/drive/engine";
import { saveDriveSettings } from "@/server/drive/settings";

const credentialsSchema = z.object({
  clientId: z.string().trim().max(300),
  clientSecret: z.string().max(300).optional(),
});

function failure(error: unknown, fallback: string): { ok: false; error: string } {
  console.error(`grabberX: ${fallback}`, error);
  return { ok: false, error: error instanceof Error && error.message ? error.message : fallback };
}

export interface DriveSettingsSaveResult {
  settings: DriveSettings;
  status: DriveStatus;
}

export async function driveStatusAction(): Promise<DriveStatus | null> {
  try {
    return await getDriveEngine().status();
  } catch (error) {
    console.error("grabberX: could not read the Google Drive status.", error);
    return null;
  }
}

export async function saveDriveSettingsAction(
  input: unknown,
): Promise<ActionResult<DriveSettingsSaveResult>> {
  const parsed = driveSettingsPatchSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "That Google Drive setting isn't valid." };
  }
  try {
    const settings = await saveDriveSettings(parsed.data);
    if (parsed.data.cacheLimitMB !== undefined) {
      await pruneDriveCache(settings.cacheLimitMB * 1024 * 1024);
    }
    await getDriveEngine().reload();
    const status = await getDriveEngine().status();
    revalidatePath("/settings");
    revalidatePath("/library");
    return { ok: true, data: { settings, status } };
  } catch (error) {
    return failure(error, "Google Drive settings couldn't be saved.");
  }
}

export async function saveDriveCredentialsAction(input: unknown): Promise<ActionResult<DriveStatus>> {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Those Google credentials aren't valid." };
  }
  try {
    await saveDriveCredentials(parsed.data);
    const status = await getDriveEngine().status();
    revalidatePath("/settings");
    return { ok: true, data: status };
  } catch (error) {
    return failure(error, "Google credentials couldn't be saved.");
  }
}

export async function startDriveSignInAction(): Promise<ActionResult<{ authUrl: string; status: DriveStatus }>> {
  try {
    const { authUrl } = await startDriveSignIn(() => {
      void getDriveEngine().reload();
    });
    const status = await getDriveEngine().status();
    return { ok: true, data: { authUrl, status } };
  } catch (error) {
    return failure(error, "Google sign-in couldn't be started.");
  }
}

export async function cancelDriveSignInAction(): Promise<ActionResult<DriveStatus>> {
  try {
    cancelDriveSignIn();
    const status = await getDriveEngine().status();
    return { ok: true, data: status };
  } catch (error) {
    return failure(error, "Sign-in couldn't be cancelled.");
  }
}

export async function signOutDriveAction(): Promise<ActionResult<DriveStatus>> {
  try {
    await signOutDrive();
    await getDriveEngine().reload();
    const status = await getDriveEngine().status();
    revalidatePath("/settings");
    revalidatePath("/library");
    return { ok: true, data: status };
  } catch (error) {
    return failure(error, "Could not sign out of Google Drive.");
  }
}

export async function syncDriveNowAction(): Promise<ActionResult<DriveStatus>> {
  try {
    const status = await getDriveEngine().syncNow();
    revalidatePath("/library");
    return { ok: true, data: status };
  } catch (error) {
    return failure(error, "Sync couldn't be started.");
  }
}

export async function clearDriveCacheAction(): Promise<ActionResult<DriveStatus>> {
  try {
    await clearDriveCache();
    const status = await getDriveEngine().status();
    return { ok: true, data: status };
  } catch (error) {
    return failure(error, "The Drive cache couldn't be cleared.");
  }
}
