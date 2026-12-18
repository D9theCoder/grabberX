import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serial } from "@/server/pool";
import { gatherHome, writeAtomic } from "@/server/store";

/**
 * What a paired phone may change on the PC, each off until turned on for that phone in Settings:
 * `canManageRuns` stops or cancels any run, clears the queue, and deletes or clears run history; `canManageFiles`
 * moves files to the PC's Recycle Bin and renames account folders; `canChangeSettings` changes the settings a phone
 * may change (`phoneSettingsPatchSchema`), the schedule and offline sync.
 *
 * `canUseDrive` changes nothing here, but sends the phone the Google sign-in and the Drive encryption keys (ADR-37).
 */
export const DEVICE_PERMISSIONS = ["canDownload", "canFavorite", "canManageRuns", "canManageFiles", "canChangeSettings", "canUseDrive"] as const;
export type DevicePermission = (typeof DEVICE_PERMISSIONS)[number];
export type DeviceAccess = Record<DevicePermission, boolean>;

export interface DeviceInfo extends DeviceAccess {
  id: string;
  label: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  lastIp: string;
}

interface StoredDevice extends DeviceInfo {
  tokenHash: string;
  /** The key this phone's Drive access is sealed to: the first one it sent while `canUseDrive` was on. */
  driveKey?: string;
}

interface DeviceState {
  file: string;
  byHash: Map<string, StoredDevice>;
  lastSaved: number;
  write: ReturnType<typeof serial>;
}

export const MAX_DEVICES = 20;
const SEEN_WRITE_INTERVAL_MS = 60_000;

// Next can load this module once for the gateway and again for a Server Action; the paired phones must be one list.
const globalKey = Symbol.for("gather.mobile.devices");
type WithState = typeof globalThis & { [globalKey]?: DeviceState };

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const accessOf = (device: Partial<DeviceAccess> | undefined) =>
  Object.fromEntries(DEVICE_PERMISSIONS.map((permission) => [permission, device?.[permission] === true])) as DeviceAccess;

function loadFromDisk(file: string): Map<string, StoredDevice> {
  const byHash = new Map<string, StoredDevice>();
  const text = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);
  const epoch = new Date(0).toISOString();
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { devices?: unknown } | null;
    for (const d of (Array.isArray(parsed?.devices) ? parsed.devices : []) as Partial<StoredDevice>[]) {
      if (typeof d.tokenHash !== "string" || typeof d.id !== "string") continue;
      byHash.set(d.tokenHash, {
        id: d.id,
        tokenHash: d.tokenHash,
        label: text(d.label, "Phone"),
        userAgent: text(d.userAgent, ""),
        createdAt: text(d.createdAt, epoch),
        lastSeenAt: text(d.lastSeenAt, epoch),
        lastIp: text(d.lastIp, ""),
        ...accessOf(d),
        ...(typeof d.driveKey === "string" ? { driveKey: d.driveKey } : {}),
      });
    }
  } catch {
    // A missing or damaged file means no phone is paired; the user pairs again. Keeping a bad file would block saving.
  }
  return byHash;
}

function state(): DeviceState {
  const holder = globalThis as WithState;
  const file = join(gatherHome(), "devices.json");
  let current = holder[globalKey];
  if (!current || current.file !== file) {
    current = holder[globalKey] = { file, byHash: loadFromDisk(file), lastSaved: 0, write: serial() };
  }
  return current;
}

function persist(current: DeviceState): Promise<void> {
  const snapshot = JSON.stringify({ devices: [...current.byHash.values()] }, null, 2);
  current.lastSaved = Date.now();
  return current.write(() => writeAtomic(current.file, snapshot));
}

function publicInfo(device: StoredDevice): DeviceInfo {
  const { tokenHash: _hash, driveKey: _key, ...info } = device;
  return info;
}

const PLATFORMS: [RegExp, string][] = [[/Android/i, "Android"], [/iPhone|iPad/i, "iPhone or iPad"], [/Windows/i, "Windows"], [/Macintosh/i, "Mac"]];
const BROWSERS: [RegExp, string][] = [[/Firefox\//, "Firefox"], [/Edg\//, "Edge"], [/Chrome\//, "Chrome"], [/Safari\//, "Safari"]];

export function describeUserAgent(userAgent: string): string {
  const nameIn = (list: [RegExp, string][]) => list.find(([pattern]) => pattern.test(userAgent))?.[1];
  const platform = nameIn(PLATFORMS) ?? "Device";
  const browser = nameIn(BROWSERS);
  if (browser) return `${platform} · ${browser}`;
  return /^grabberX Beta\b/.test(userAgent) ? `${platform} · grabberX Beta` : platform;
}

export class DeviceLimitError extends Error {
  constructor() {
    super(`${MAX_DEVICES} phones are already paired. Revoke one in Settings first.`);
  }
}

export async function createDevice(input: { userAgent: string; ip: string; now?: Date }): Promise<{ token: string; device: DeviceInfo }> {
  const current = state();
  if (current.byHash.size >= MAX_DEVICES) throw new DeviceLimitError();
  const token = randomBytes(32).toString("base64url");
  const stamp = (input.now ?? new Date()).toISOString();
  const userAgent = input.userAgent.slice(0, 300);
  const stored: StoredDevice = {
    id: randomUUID(),
    tokenHash: hashToken(token),
    label: describeUserAgent(userAgent),
    userAgent,
    createdAt: stamp,
    lastSeenAt: stamp,
    lastIp: input.ip.slice(0, 64),
    ...accessOf(undefined),
  };
  current.byHash.set(stored.tokenHash, stored);
  await persist(current);
  return { token, device: publicInfo(stored) };
}

const deviceOf = (token: string | null) => (token && token.length <= 100 ? state().byHash.get(hashToken(token)) : undefined);

/**
 * Synchronous so the gateway can call it on every request. The lookup is by SHA-256 of the cookie, so the
 * comparison never sees the secret itself and gives a guesser nothing to time.
 */
export function authorizeSession(token: string | null, ip?: string, now: number = Date.now()): boolean {
  const device = deviceOf(token);
  if (!device) return false;
  const current = state();
  device.lastSeenAt = new Date(now).toISOString();
  if (ip) device.lastIp = ip.slice(0, 64);
  if (now - current.lastSaved > SEEN_WRITE_INTERVAL_MS) void persist(current).catch(() => {});
  return true;
}

export const canDeviceDownload = (token: string | null): boolean => deviceOf(token)?.canDownload === true;
export const canDeviceFavorite = (token: string | null): boolean => deviceOf(token)?.canFavorite === true;
/** Every permission of the phone holding `token`; all false for an unknown or missing session. */
export const deviceAccess = (token: string | null): DeviceAccess => accessOf(deviceOf(token));

/** Changes the phone with this id and saves; false when there is none. */
async function change(id: string, apply: (device: StoredDevice, current: DeviceState) => void): Promise<boolean> {
  const current = state();
  const device = [...current.byHash.values()].find((entry) => entry.id === id);
  if (!device) return false;
  apply(device, current);
  await persist(current);
  return true;
}

export function setDevicePermission(id: string, permission: DevicePermission, on: boolean): Promise<boolean> {
  return change(id, (device) => {
    device[permission] = on;
    // Turning it on again starts over, for a phone that lost its key.
    if (permission === "canUseDrive" && !on) delete device.driveKey;
  });
}

/**
 * Notes the key a phone's Drive access is sealed to. "other" when the phone sent another key before: a session cookie
 * overheard on the network can't be used to have the secrets sealed to someone else's key.
 */
export async function pinDriveKey(token: string | null, key: string): Promise<"pinned" | "other" | "forbidden"> {
  const device = deviceOf(token);
  if (!device?.canUseDrive) return "forbidden";
  if (device.driveKey === undefined) {
    device.driveKey = key;
    await persist(state());
  }
  return device.driveKey === key ? "pinned" : "other";
}

export const setDeviceCanDownload = (id: string, on: boolean) => setDevicePermission(id, "canDownload", on);
export const setDeviceCanFavorite = (id: string, on: boolean) => setDevicePermission(id, "canFavorite", on);

export function listDevices(): DeviceInfo[] {
  return [...state().byHash.values()].map(publicInfo).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export async function renameDevice(id: string, label: string): Promise<boolean> {
  const clean = label.trim().slice(0, 40);
  if (clean === "") return false;
  return change(id, (device) => {
    device.label = clean;
  });
}

export function revokeDevice(id: string): Promise<boolean> {
  return change(id, (device, current) => current.byHash.delete(device.tokenHash));
}

export async function revokeSession(token: string | null): Promise<boolean> {
  if (!token) return false;
  const current = state();
  if (!current.byHash.delete(hashToken(token))) return false;
  await persist(current);
  return true;
}

export async function revokeAllDevices(): Promise<number> {
  const current = state();
  const count = current.byHash.size;
  if (count === 0) return 0;
  current.byHash.clear();
  await persist(current);
  return count;
}
