import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizeSession,
  canDeviceDownload,
  createDevice,
  DevicesUnreadableError,
  DeviceLimitError,
  describeUserAgent,
  hashToken,
  listDevices,
  deviceAccess,
  MAX_DEVICES,
  driveKeyMatch,
  IDLE_LIMIT_MS,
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
/** Paired over TLS, as every phone pairs now, with its Drive key. */
const phone = (ip = "192.168.1.20", driveKey = "key-1") => createDevice({ userAgent: ANDROID, ip, secure: true, driveKey });
/** What a phone paired before HTTPS looks like once loaded from devices.json. */
const oldPhone = () => createDevice({ userAgent: ANDROID, ip: "192.168.1.30", secure: false, driveKey: "ignored" });
/** A request over TLS, which is how a phone paired now talks. */
const auth = (token: string | null, ip?: string) => authorizeSession(token, ip, true);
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
    expect(auth(token, "192.168.1.20")).toBe(true);
    for (const wrong of [token + "x", null, ""]) expect(auth(wrong)).toBe(false);
    const file = await readFile(join(home, "devices.json"), "utf8");
    expect(file).not.toContain(token);
    expect(file).toContain(hashToken(token));
    expect(JSON.stringify(listDevices())).not.toContain("tokenHash");
  });

  it("revokes one phone and keeps the others, or revokes every phone", async () => {
    const a = await phone();
    const b = await phone("192.168.1.21");
    expect(await revokeDevice(a.device.id)).toBe(true);
    expect([auth(a.token), auth(b.token)]).toEqual([false, true]);
    expect(await revokeDevice(a.device.id)).toBe(false);
    const c = await phone();
    expect(await revokeAllDevices()).toBe(2);
    expect([auth(b.token), auth(c.token)]).toEqual([false, false]);
    expect(listDevices()).toEqual([]);
  });

  it("logs out by token", async () => {
    const { token } = await phone();
    expect(await revokeSession(token)).toBe(true);
    expect(auth(token)).toBe(false);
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

  it("keeps phones paired across a reload from disk, even when the file is damaged, and starts empty when its copy is too", async () => {
    const { device } = await phone();
    // Listed, not asked with its token: that would save the file again in the background.
    const paired = () => listDevices().map(({ id }) => id);
    forget();
    expect(paired()).toEqual([device.id]);
    await writeFile(join(home, "devices.json"), "{not json", "utf8");
    forget();
    expect(paired()).toEqual([device.id]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const name of ["devices.json", "devices.json.bak"]) await writeFile(join(home, name), "{not json", "utf8");
    forget();
    expect(listDevices()).toEqual([]);
  });

  it("calls no phone unpaired while the file can't be opened, and reads it again once it can", async () => {
    const { token } = await phone();
    const file = join(home, "devices.json");
    const saved = await readFile(file, "utf8");
    // A folder in its place can't be read as a file: the stand-in for a file another program holds.
    await rm(file);
    await mkdir(file);
    forget();
    expect(() => auth(token)).toThrow(DevicesUnreadableError);
    await rm(file, { recursive: true });
    await writeFile(file, saved, "utf8");
    expect(auth(token)).toBe(true);
  });

  it("seals Drive access only to the key the phone sent when it paired, never to one sent later", async () => {
    const { token, device } = await phone();
    expect(deviceAccess(token).canUseDrive).toBe(false);
    expect(driveKeyMatch(token, "key-1")).toBe("forbidden");
    await setDevicePermission(device.id, "canUseDrive", true);
    // Someone holding a copied session cookie posts a key first; it doesn't take, and the phone's own still works.
    expect(driveKeyMatch(token, "attacker-key")).toBe("other");
    expect(driveKeyMatch(token, "key-1")).toBe("pinned");
    forget();
    expect(driveKeyMatch(token, "key-1")).toBe("pinned");
    expect(driveKeyMatch("wrong", "key-1")).toBe("forbidden");
    expect(JSON.stringify(listDevices())).not.toContain("key-1");
    // Turning the switch off and on keeps the key from pairing: it doesn't reopen a first-key race.
    await setDevicePermission(device.id, "canUseDrive", false);
    expect(driveKeyMatch(token, "key-1")).toBe("forbidden");
    await setDevicePermission(device.id, "canUseDrive", true);
    expect(driveKeyMatch(token, "attacker-key")).toBe("other");
    expect(driveKeyMatch(token, "key-1")).toBe("pinned");
  });

  it("gives no Drive access to a phone that paired without a key, or over plain HTTP", async () => {
    const keyless = await createDevice({ userAgent: ANDROID, ip: "192.168.1.40", secure: true });
    const old = await oldPhone();
    for (const { token, device } of [keyless, old]) {
      await setDevicePermission(device.id, "canUseDrive", true);
      expect(driveKeyMatch(token, "key-1")).toBe("unbound");
      expect(driveKeyMatch(token, "ignored")).toBe("unbound");
    }
  });

  it("refuses Drive to a phone whose key was saved before HTTPS, until it pairs again and is allowed", async () => {
    const stored = { id: "old", tokenHash: hashToken("old-token"), label: "Phone", lastSeenAt: new Date().toISOString(), canUseDrive: true, driveKey: "key-1" };
    await writeFile(join(home, "devices.json"), JSON.stringify({ devices: [stored] }));
    forget();
    expect(driveKeyMatch("old-token", "key-1")).toBe("unbound");
    const again = await phone();
    expect(driveKeyMatch(again.token, "key-1")).toBe("forbidden");
    await setDevicePermission(again.device.id, "canUseDrive", true);
    expect(driveKeyMatch(again.token, "key-1")).toBe("pinned");
  });

  it("never serves a phone paired over TLS over plain HTTP, and keeps an old phone working until it pairs again", async () => {
    const { token, device } = await phone();
    expect(authorizeSession(token, "192.168.1.20", false)).toBe(false);
    expect(authorizeSession(token, "192.168.1.20", true)).toBe(true);
    expect(device.secure).toBe(true);
    const old = await oldPhone();
    expect(old.device.secure).toBe(false);
    expect([authorizeSession(old.token, undefined, false), authorizeSession(old.token, undefined, true)]).toEqual([true, true]);
    forget();
    expect(listDevices().map((entry) => entry.secure).sort()).toEqual([false, true]);
    expect(authorizeSession(token, undefined, false)).toBe(false);
  });

  it("stops a session unused for longer than the idle limit, and marks it in the list", async () => {
    const now = new Date("2026-12-01T00:00:00Z");
    const { token } = await createDevice({ userAgent: ANDROID, ip: "192.168.1.20", secure: true, now });
    const later = now.getTime() + IDLE_LIMIT_MS - 1000;
    expect(authorizeSession(token, undefined, true, later)).toBe(true);
    // Used just now, so the limit counts from here.
    expect(authorizeSession(token, undefined, true, later + IDLE_LIMIT_MS - 1000)).toBe(true);
    const idle = later + 2 * IDLE_LIMIT_MS;
    expect(authorizeSession(token, undefined, true, idle)).toBe(false);
    expect(listDevices(idle)[0]!.expired).toBe(true);
    expect(listDevices(later)[0]!.expired).toBe(false);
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
