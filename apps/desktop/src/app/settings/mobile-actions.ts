"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { attempt, refuse, succeed } from "@/app/attempt";
import { DEVICE_PERMISSIONS, renameDevice, revokeAllDevices, revokeDevice, setDevicePermission } from "@/server/mobile/devices";
import type { DevicePermission } from "@/server/mobile/devices";
import { createPairingOffer, disableMobileAccess, enableMobileAccess, getMobileStatus } from "@/server/mobile/service";
import type { MobileStatus, PairingOffer } from "@/server/mobile/service";

const hoursInput = z.union([z.literal(0), z.literal(1), z.literal(8)]);

const portTaken = (fallback: string) => (error: unknown) =>
  error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "EADDRINUSE"
    ? "Another program is using the port grabberX needs for phones. Close it, or set GATHER_MOBILE_PORT to a free port, then restart grabberX."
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
