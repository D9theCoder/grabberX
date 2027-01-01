import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serial } from "@/server/pool";
import { gatherHome, writeAtomic } from "@/server/store";

/**
 * What a paired phone may change on the PC, each off until turned on for that phone in Settings:
 * `canManageRuns` stops or cancels any run, clears the queue, and deletes or clears run history; `canManageFiles`
 * moves files to the PC's Recycle Bin and renames account folders; `canAddFiles` makes folders and copies the phone's
 * own photos and videos into the library (ADR-45), and deletes nothing; `canChangeSettings` changes the settings a phone
 * may change (`phoneSettingsPatchSchema`), the schedule and offline sync.
 *
 * `canUseDrive` changes nothing here, but sends the phone the Google sign-in and the Drive encryption keys (ADR-37).
 */
export const DEVICE_PERMISSIONS = ["canDownload", "canFavorite", "canManageRuns", "canManageFiles", "canAddFiles", "canChangeSettings", "canUseDrive"] as const;
export type DevicePermission = (typeof DEVICE_PERMISSIONS)[number];
export type DeviceAccess = Record<DevicePermission, boolean>;

export interface DeviceInfo extends DeviceAccess {
  id: string;
  label: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  lastIp: string;
  /**
   * Paired over HTTPS with the PC's pinned certificate (ADR-18). A phone paired before that talks plain HTTP, gets no
   * Google Drive access and is asked, on the phone and here, to pair again.
   */
  secure: boolean;
  /** Unused for longer than `IDLE_LIMIT_MS`, so its session no longer works; it pairs again. */
  expired: boolean;
}

interface StoredDevice extends Omit<DeviceInfo, "expired"> {
  tokenHash: string;
  /**
   * The key this phone's Drive access is sealed to, sent in its pairing request. Only the holder of the one-time code
   * could make that request, so a session cookie someone else got hold of can't have the secrets sealed to their key.
   */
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
/** A session unused this long stops working, so a token copied long ago is no use. Long enough for a trip away. */
export const IDLE_LIMIT_MS = 90 * 24 * 3600_000;

// Next can load this module once for the gateway and again for a Server Action; the paired phones must be one list.
const globalKey = Symbol.for("gather.mobile.devices");
type WithState = typeof globalThis & { [globalKey]?: DeviceState };

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

const accessOf = (device: Partial<DeviceAccess> | undefined) =>
  Object.fromEntries(DEVICE_PERMISSIONS.map((permission) => [permission, device?.[permission] === true])) as DeviceAccess;

/**
 * devices.json is there but can't be opened right now (antivirus, a backup tool). Saying "not paired" to every phone, or
 * saving an empty list over it, would cost the user every pairing, so requests fail and the next one reads it again.
 */
export class DevicesUnreadableError extends Error {}

const backupOf = (file: string) => `${file}.bak`;

/** What devices.json holds, or its copy when it is damaged; null when no phone was ever paired. */
function readDevicesFile(file: string): unknown {
  const read = (path: string): string | null => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new DevicesUnreadableError("The list of paired phones couldn't be opened just now.", { cause: error });
    }
  };
  const text = read(file);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    const copy = read(backupOf(file));
    if (copy === null) throw error;
    return JSON.parse(copy);
  }
}

function loadFromDisk(file: string): Map<string, StoredDevice> {
  const byHash = new Map<string, StoredDevice>();
  const text = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);
  const epoch = new Date(0).toISOString();
  try {
    const parsed = readDevicesFile(file) as { devices?: unknown } | null;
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
        secure: d.secure === true,
        ...accessOf(d),
        ...(typeof d.driveKey === "string" ? { driveKey: d.driveKey } : {}),
      });
    }
  } catch (error) {
    if (error instanceof DevicesUnreadableError) throw error;
    // Damaged, and so was the copy: no phone is paired, and the user pairs again. Keeping a bad file would block saving.
    console.warn("grabberX: the list of paired phones was damaged, so phones have to pair again.", error);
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

/** `seenOnly` leaves the copy alone: it only has to know which phones are paired and what each may do. */
function persist(current: DeviceState, seenOnly = false): Promise<void> {
  const snapshot = JSON.stringify({ devices: [...current.byHash.values()] }, null, 2);
  current.lastSaved = Date.now();
  return current.write(async () => {
    await writeAtomic(current.file, snapshot);
    if (!seenOnly) await writeAtomic(backupOf(current.file), snapshot);
  });
}

const isIdle = (device: StoredDevice, now: number) => now - Date.parse(device.lastSeenAt) > IDLE_LIMIT_MS;

function publicInfo(device: StoredDevice, now = Date.now()): DeviceInfo {
  const { tokenHash: _hash, driveKey: _key, ...info } = device;
  return { ...info, expired: isIdle(device, now) };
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
    super(`${MAX_DEVICES} phones are already paired. Remove one in Settings → Phones first.`);
  }
}

export async function createDevice(input: {
  userAgent: string;
  ip: string;
  /** Paired over TLS. */
  secure: boolean;
  /** The phone's Drive public key (base64 SPKI) from its pairing request. */
  driveKey?: string;
  now?: Date;
}): Promise<{ token: string; device: DeviceInfo }> {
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
    secure: input.secure,
    ...accessOf(undefined),
    ...(input.secure && input.driveKey ? { driveKey: input.driveKey } : {}),
  };
  current.byHash.set(stored.tokenHash, stored);
  await persist(current);
  return { token, device: publicInfo(stored) };
}

const deviceOf = (token: string | null) => (token && token.length <= 100 ? state().byHash.get(hashToken(token)) : undefined);

/**
 * Synchronous so the gateway can call it on every request. The lookup is by SHA-256 of the cookie, so the
 * comparison never sees the secret itself and gives a guesser nothing to time. A phone paired over TLS is refused
 * over plain HTTP, and a session idle past `IDLE_LIMIT_MS` is refused, so the phone pairs again.
 */
export function authorizeSession(token: string | null, ip?: string, secure = false, now: number = Date.now()): boolean {
  const device = deviceOf(token);
  if (!device) return false;
  if (device.secure && !secure) return false;
  if (isIdle(device, now)) return false;
  const current = state();
  device.lastSeenAt = new Date(now).toISOString();
  if (ip) device.lastIp = ip.slice(0, 64);
  if (now - current.lastSaved > SEEN_WRITE_INTERVAL_MS) void persist(current, true).catch(() => {});
  return true;
}

export const canDeviceDownload = (token: string | null): boolean => deviceOf(token)?.canDownload === true;
export const canDeviceFavorite = (token: string | null): boolean => deviceOf(token)?.canFavorite === true;
export const deviceIdOf = (token: string | null): string | null => deviceOf(token)?.id ?? null;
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
  });
}

/**
 * Whether `key` is the one this phone's Drive access may be sealed to: the key it sent when it paired. "unbound" for a
 * phone that paired without one (over plain HTTP, or before keys were sent at pairing), "other" for another key. Never
 * pinned on first use: a session cookie read off the network could then win the race and get the Google sign-in.
 */
export function driveKeyMatch(token: string | null, key: string): "pinned" | "other" | "unbound" | "forbidden" {
  const device = deviceOf(token);
  if (!device?.canUseDrive) return "forbidden";
  if (!device.secure || device.driveKey === undefined) return "unbound";
  return device.driveKey === key ? "pinned" : "other";
}

export function listDevices(now = Date.now()): DeviceInfo[] {
  return [...state().byHash.values()].map((device) => publicInfo(device, now)).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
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
