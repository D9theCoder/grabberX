"use server";

import { revalidatePath } from "next/cache";
import { isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import { offlineSettingsPatchSchema, parseOfflineProfile } from "@grabberx/shared/lib/offline";
import type { OfflineEngineStatus, OfflineSettings } from "@grabberx/shared/lib/offline";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { attempt, refuse, succeed } from "@/app/attempt";
import { DEVICE_PERMISSIONS, renameDevice, revokeAllDevices, revokeDevice, setDevicePermission } from "@/server/mobile/devices";
import type { DevicePermission } from "@/server/mobile/devices";
import { createPairingOffer, disableMobileAccess, enableMobileAccess, getMobileStatus } from "@/server/mobile/service";
import type { MobileStatus, PairingOffer } from "@/server/mobile/service";
import { defaultOfflineCacheDir, moveOfflineCopies, offlineFilesCacheDir } from "@/server/offline/cache";
import { getOfflineEngine, notifyOfflineSettingsChanged, startOfflineEngine, stopOfflineEngine } from "@/server/offline/engine";
import { getOfflineSettings, resolveOfflineCacheDir, saveOfflineCacheDir, saveOfflineSettings } from "@/server/offline/settings";

const hoursInput = z.union([z.literal(0), z.literal(1), z.literal(8)]);

const portTaken = (fallback: string) => (error: unknown) =>
  error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "EADDRINUSE"
    ? "Another program is using the mobile port. Set GATHER_MOBILE_PORT to a free port and restart grabberX."
    : fallback;

/** A change to the paired phones: runs it, then answers with how things stand. `change` returns why it couldn't. */
async function changePhones(fallback: string, change: () => Promise<string | void>): Promise<ActionResult<MobileStatus>> {
  return attempt(
    fallback,
    async () => {
      const problem = await change();
      if (problem) return refuse(problem);
      revalidatePath("/settings");
      return succeed(await getMobileStatus());
    },
    portTaken(fallback),
  );
}

export async function setMobileAccessAction(input: unknown): Promise<ActionResult<MobileStatus>> {
  const parsed = z.object({ enabled: z.boolean(), autoOffHours: hoursInput.optional(), forget: z.boolean().optional() }).safeParse(input);
  if (!parsed.success) return refuse("That choice isn't valid.");
  return changePhones("Sharing couldn't be changed.", async () => {
    if (parsed.data.enabled) await enableMobileAccess(parsed.data.autoOffHours ?? 0);
    else await disableMobileAccess({ forget: parsed.data.forget === true });
  });
}

export async function createPairingOfferAction(address?: unknown): Promise<ActionResult<PairingOffer>> {
  const fallback = "The code couldn't be made.";
  return attempt(
    fallback,
    async () => {
      const offer = await createPairingOffer(typeof address === "string" ? address : undefined);
      return offer ? succeed(offer) : refuse("Turn on sharing first, and check that this PC is on a network.");
    },
    portTaken(fallback),
  );
}

export async function revokeDeviceAction(id: unknown): Promise<ActionResult<MobileStatus>> {
  if (typeof id !== "string") return refuse("That phone isn't valid.");
  return changePhones("That phone couldn't be removed.", async () => {
    await revokeDevice(id);
  });
}

export async function revokeAllDevicesAction(): Promise<ActionResult<MobileStatus>> {
  return changePhones("The phones couldn't be removed.", async () => {
    await revokeAllDevices();
  });
}

export async function renameDeviceAction(id: unknown, label: unknown): Promise<ActionResult<MobileStatus>> {
  if (typeof id !== "string" || typeof label !== "string") return refuse("That name isn't valid.");
  return changePhones("That name couldn't be saved.", async () => ((await renameDevice(id, label)) ? undefined : "Enter a name."));
}

export async function setDevicePermissionAction(id: unknown, permission: unknown, on: unknown): Promise<ActionResult<MobileStatus>> {
  if (typeof id !== "string" || typeof on !== "boolean" || !DEVICE_PERMISSIONS.includes(permission as DevicePermission)) {
    return refuse("That permission isn't valid.");
  }
  return changePhones("That permission couldn't be saved.", async () =>
    (await setDevicePermission(id, permission as DevicePermission, on)) ? undefined : "That phone isn't paired anymore.",
  );
}

export interface OfflineSettingsSaveResult {
  settings: OfflineSettings;
  status: OfflineEngineStatus;
}

async function offlineResult(settings: OfflineSettings): Promise<ActionResult<OfflineSettingsSaveResult>> {
  const status = await getOfflineEngine().status();
  revalidatePath("/settings");
  return succeed({ settings, status });
}

export async function saveOfflineSettingsAction(input: unknown): Promise<ActionResult<OfflineSettingsSaveResult>> {
  const parsed = offlineSettingsPatchSchema.safeParse(input);
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "That offline setting isn't valid.");
  return attempt("Offline settings couldn't be saved.", async () => {
    const settings = await saveOfflineSettings(parsed.data);
    notifyOfflineSettingsChanged();
    return offlineResult(settings);
  });
}

/** Applies an exported offline profile. Sync stays on or off as it is; what the profile doesn't name stays too. */
export async function importOfflineProfileAction(input: unknown): Promise<ActionResult<OfflineSettingsSaveResult & { ignored: number }>> {
  if (typeof input !== "string" || input.length > 1_000_000) return refuse("That isn't a grabberX offline profile.");
  const parsed = parseOfflineProfile(input);
  if ("error" in parsed) return refuse(parsed.error);
  return attempt("The profile couldn't be applied.", async () => {
    const settings = await saveOfflineSettings(parsed.patch);
    notifyOfflineSettingsChanged();
    const result = await offlineResult(settings);
    return result.ok ? succeed({ ...result.data, ignored: parsed.ignored }) : result;
  });
}

/** Tries again every copy the PC gave up on, and every file it was leaving alone for a while. */
export async function retryOfflineCopiesAction(): Promise<ActionResult<OfflineSettingsSaveResult>> {
  return attempt("The copies couldn't be tried again.", async () => {
    await getOfflineEngine().retryFailed();
    return offlineResult(await getOfflineSettings());
  });
}

function inside(outer: string, inner: string): boolean {
  const rel = relative(resolve(outer), resolve(inner));
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Desktop only, and not part of `offlineSettingsPatchSchema`: a phone must not be able to choose a folder.
 * The engine is stopped while the copies move, so no conversion writes into the old folder meanwhile.
 */
export async function saveOfflineCacheDirAction(input: unknown): Promise<ActionResult<OfflineSettingsSaveResult>> {
  if (typeof input !== "string") return refuse("That folder isn't valid.");
  const fallback = "The folder couldn't be changed.";
  return attempt(
    fallback,
    async () => {
      const target = await resolveOfflineCacheDir(input);
      if (target !== (await getOfflineSettings()).cacheDir) {
        const from = offlineFilesCacheDir();
        const to = target || defaultOfflineCacheDir();
        const same = resolve(from).toLowerCase() === resolve(to).toLowerCase();
        if (!same && (inside(from, to) || inside(to, from))) {
          return refuse("Choose a folder that is not inside the current one, and does not contain it.");
        }
        await stopOfflineEngine();
        try {
          if (!same) await moveOfflineCopies(from, to);
          await saveOfflineCacheDir(target);
        } finally {
          startOfflineEngine();
        }
      }
      notifyOfflineSettingsChanged();
      return offlineResult(await getOfflineSettings());
    },
    (error) => (error instanceof Error ? error.message : fallback),
  );
}

/** The Settings page asks this every few seconds while it is open, to show what the PC is preparing. */
export async function offlineStatusAction(): Promise<OfflineEngineStatus | null> {
  try {
    return await getOfflineEngine().status();
  } catch (error) {
    console.error("grabberX: could not read the offline status.", error);
    return null;
  }
}
