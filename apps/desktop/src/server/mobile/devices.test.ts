import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  authorizeSession,
  canDeviceDownload,
  createDevice,
  DeviceLimitError,
  describeUserAgent,
  hashToken,
  listDevices,
  deviceAccess,
  MAX_DEVICES,
  pinDriveKey,
  renameDevice,
  revokeAllDevices,
  revokeDevice,
  revokeSession,
  setDeviceCanDownload,
  setDevicePermission,
} from "@/server/mobile/devices";
import { fileSandbox } from "@/test/kit";

const box = fileSandbox();
let home = "";
let homes = 0;

beforeEach(async () => {
  home = join(box.root, `home-${++homes}`);
  await mkdir(home);
  process.env.GATHER_HOME = home;
});

const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36";
const phone = (ip = "192.168.1.20") => createDevice({ userAgent: ANDROID, ip });
/** As after a restart: only the file is left. */
const forget = () => delete (globalThis as Record<symbol, unknown>)[Symbol.for("gather.mobile.devices")];

describe("describeUserAgent", () => {
  it.each([
    [ANDROID, "Android · Chrome"],
    ["Mozilla/5.0 (Windows NT 10.0) Firefox/130.0", "Windows · Firefox"],
    ["grabberX (Android)", "Android"],
    ["grabberX Beta (Android)", "Android · grabberX Beta"],
    ["", "Device"],
  ])("names the platform and browser of %j", (agent, label) => {
    expect(describeUserAgent(agent)).toBe(label);
  });
});

describe("devices", () => {
  it("pairs a phone, accepts its token, and stores and lists only a hash", async () => {
    const { token, device } = await phone();
    expect(device.label).toBe("Android · Chrome");
    expect(authorizeSession(token, "192.168.1.20")).toBe(true);
    for (const wrong of [token + "x", null, ""]) expect(authorizeSession(wrong)).toBe(false);
    const file = await readFile(join(home, "devices.json"), "utf8");
    expect(file).not.toContain(token);
    expect(file).toContain(hashToken(token));
    expect(JSON.stringify(listDevices())).not.toContain("tokenHash");
  });

  it("revokes one phone and keeps the others, or revokes every phone", async () => {
    const a = await phone();
    const b = await phone("192.168.1.21");
    expect(await revokeDevice(a.device.id)).toBe(true);
    expect([authorizeSession(a.token), authorizeSession(b.token)]).toEqual([false, true]);
    expect(await revokeDevice(a.device.id)).toBe(false);
    const c = await phone();
    expect(await revokeAllDevices()).toBe(2);
    expect([authorizeSession(b.token), authorizeSession(c.token)]).toEqual([false, false]);
    expect(listDevices()).toEqual([]);
  });

  it("logs out by token", async () => {
    const { token } = await phone();
    expect(await revokeSession(token)).toBe(true);
    expect(authorizeSession(token)).toBe(false);
    expect(await revokeSession(token)).toBe(false);
    expect(await revokeSession(null)).toBe(false);
  });

  it("renames a phone and rejects an empty name", async () => {
    const { device } = await phone();
    expect(await renameDevice(device.id, "  My phone  ")).toBe(true);
    expect(listDevices()[0]!.label).toBe("My phone");
    expect(await renameDevice(device.id, "   ")).toBe(false);
  });

  it("refuses more than the limit", async () => {
    for (let i = 0; i < MAX_DEVICES; i += 1) await phone();
    await expect(phone()).rejects.toBeInstanceOf(DeviceLimitError);
  });

  it("keeps phones paired across a reload from disk, and starts empty when the file is damaged", async () => {
    const { token } = await phone();
    forget();
    expect(authorizeSession(token)).toBe(true);
    await writeFile(join(home, "devices.json"), "{not json", "utf8");
    forget();
    expect(listDevices()).toEqual([]);
  });

  it("pins the first key a phone sends while it may view Drive, until the switch is turned off", async () => {
    const { token, device } = await phone();
    expect(deviceAccess(token).canUseDrive).toBe(false);
    expect(await pinDriveKey(token, "key-1")).toBe("forbidden");
    await setDevicePermission(device.id, "canUseDrive", true);
    expect(await pinDriveKey(token, "key-1")).toBe("pinned");
    forget();
    expect(await pinDriveKey(token, "key-2")).toBe("other");
    expect(await pinDriveKey(token, "key-1")).toBe("pinned");
    expect(await pinDriveKey("wrong", "key-1")).toBe("forbidden");
    expect(JSON.stringify(listDevices())).not.toContain("key-1");

    await setDevicePermission(device.id, "canUseDrive", false);
    expect(await pinDriveKey(token, "key-1")).toBe("forbidden");
    await setDevicePermission(device.id, "canUseDrive", true);
    expect(await pinDriveKey(token, "key-2")).toBe("pinned");
  });

  it("defaults canDownload to false, toggles per device, persists, and removes on revoke", async () => {
    const a = await phone();
    const b = await phone("192.168.1.21");
    const can = () => [canDeviceDownload(a.token), canDeviceDownload(b.token)];
    expect(a.device.canDownload).toBe(false);
    expect(can()).toEqual([false, false]);
    expect(await setDeviceCanDownload(a.device.id, true)).toBe(true);
    expect(can()).toEqual([true, false]);
    forget();
    expect(can()).toEqual([true, false]);
    expect(await setDeviceCanDownload(a.device.id, false)).toBe(true);
    expect(can()).toEqual([false, false]);
    expect(await setDeviceCanDownload("missing-id", true)).toBe(false);
    await setDeviceCanDownload(a.device.id, true);
    await revokeDevice(a.device.id);
    expect(canDeviceDownload(a.token)).toBe(false);
  });
});
