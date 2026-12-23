import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeSession, createDevice, DevicesUnreadableError, describeUserAgent, hashToken, listDevices, driveKeyMatch, setDevicePermission } from "@/server/mobile/devices";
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
  it("keeps phones paired across a reload, a damaged file and one that can't be opened", async () => {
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
});
