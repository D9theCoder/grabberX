import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as mediaGet } from "@/app/api/media/route";
import { describeDriveStatus } from "@grabberx/shared/lib/drive";
import { phoneActionSchema } from "@grabberx/shared/lib/mobile-actions";
import { cancelDriveSignIn } from "@/server/drive/auth";
import { clearDriveCache, getCachedOrFetchDriveFile } from "@/server/drive/cache";
import { listDriveAccountFiles, listDriveAccounts } from "@/server/drive/catalog";
import { phoneDriveView } from "@/server/drive/commands";
import { recoveryCodeOf } from "@/server/drive/crypto";
import { getDriveEngine, stopDriveEngine } from "@/server/drive/engine";
import { addDriveKey, createDriveKey, getDriveKeyStatus, getDriveRecoveryCode } from "@/server/drive/keys";
import { getDriveSettings, saveDriveEncryption, saveDriveSettings } from "@/server/drive/settings";
import { listAccountMedia } from "@/server/gallery-media";
import { moveAccountFolder } from "@/server/library";
import { savePoster } from "@/server/thumbs";
import {
  clearDriveSingletons,
  createDriveSandbox,
  FakeDriveServer,
  removeDriveSandbox,
  signInViaLoopback,
} from "@/test/fake-drive";
import type { DriveSandbox } from "@/test/fake-drive";

const MB = 1024 * 1024;
const CHUNK = 2 * MB;
const HEADER = 64;
const STRIDE = 64 * 1024 + 16;
const FOLDER = "application/vnd.google-apps.folder";

let sandbox: DriveSandbox | null = null;
let mediaRoot = "";
let homeDir = "";
let drive: FakeDriveServer;
let photo: Buffer;

beforeAll(async () => {
  // Noise, so that the picture is bigger than its preview.
  const [width, height] = [1200, 800];
  photo = await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  drive = new FakeDriveServer();
  await drive.start();
});

afterAll(async () => {
  await stopDriveEngine();
  cancelDriveSignIn();
  await drive.stop();
  await removeDriveSandbox(sandbox);
});

beforeEach(async () => {
  await stopDriveEngine();
  cancelDriveSignIn();
  await removeDriveSandbox(sandbox);
  sandbox = await createDriveSandbox(drive);
  ({ mediaRoot, homeDir } = sandbox);
});

async function addFile(account: string, path: string, data: Buffer): Promise<void> {
  const full = join(mediaRoot, account, path);
  await mkdir(join(full, ".."), { recursive: true });
  await writeFile(full, data);
}

async function connect(accounts: string[]): Promise<void> {
  await signInViaLoopback(drive);
  await saveDriveSettings({ enabled: true, accounts });
}

const sync = () => getDriveEngine().syncNow();
const driveFiles = () => [...drive.nodes.values()].filter((node) => node.mimeType !== FOLDER);
const driveFolders = () => [...drive.nodes.values()].filter((node) => node.mimeType === FOLDER);
const onlyFile = () => {
  expect(driveFiles()).toHaveLength(1);
  return driveFiles()[0]!;
};

function get(account: string, path: string, options: { range?: string; thumb?: number } = {}) {
  const query = `account=${account}&path=${path}${options.thumb ? `&thumb=${options.thumb}` : ""}`;
  const headers: Record<string, string> = options.range ? { range: options.range } : {};
  return mediaGet(new Request(`http://127.0.0.1/api/media?${query}`, { headers }));
}

const bytesOf = async (response: Response) => Buffer.from(await response.arrayBuffer());

/** What a PC that has never seen these files knows: nothing but what Drive and the key file tell it. */
async function forgetEverythingRemembered(): Promise<void> {
  await stopDriveEngine();
  await rm(join(homeDir, "drive-index.json"), { force: true });
  await clearDriveCache();
  clearDriveSingletons();
  drive.mediaRanges = [];
}

/** Removes the local copies, so that the app has to go to Drive for them. */
async function removeLocal(account: string): Promise<void> {
  await rm(join(mediaRoot, account), { recursive: true, force: true });
}

describe("Google Drive encryption", () => {
  it("is on by default and uploads nothing until there is a key", async () => {
    expect((await getDriveSettings()).encrypt).toBe(true);
    await addFile("acct_a", "Image/100_1.png", photo);
    await connect(["acct_a"]);

    const waiting = await sync();
    expect(waiting.state).toBe("idle");
    expect(drive.uploadCount).toBe(0);
    // Not even the account's folder: its name would already say too much.
    expect(driveFolders().map((folder) => folder.name)).toEqual(["grabberX"]);
    expect(waiting.encryption).toMatchObject({ on: true, keyId: null, lockedFolders: 0 });
    expect(waiting.accounts[0]).toMatchObject({ account: "acct_a", pendingUploads: 1 });
    expect(describeDriveStatus(waiting).headline).toBe("Set up encryption to start uploading.");
    expect((await phoneDriveView()).detail).toBe("Set it up on the PC, in Settings → Drive.");

    await createDriveKey();
    const synced = await sync();
    expect(drive.uploadCount).toBe(1);
    expect(synced.encryption.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(synced.accounts[0]).toMatchObject({ state: "synced", pendingUploads: 0 });
  });

  it("can't be turned off by a phone", () => {
    expect(phoneActionSchema.safeParse({ action: "drive.save", patch: { encrypt: false } }).success).toBe(false);
  });

  it("tells Drive neither names nor contents, and another PC with the key reads it all back", async () => {
    const video = randomBytes(5 * MB + 123);
    await addFile("secret_account", "Image/1800000000000_1.png", photo);
    await addFile("secret_account", "Video/2026/1800000000001_1.mp4", video);
    await addFile("secret_account", "archive.sqlite3", Buffer.from("SQLite format 3"));
    await addFile("secret_account", "Image/1800000000002_1.jpg.part", Buffer.from("partial"));
    await createDriveKey();
    await connect(["secret_account"]);
    expect((await sync()).state).toBe("idle");

    expect(driveFiles()).toHaveLength(2);
    const described = JSON.stringify([...drive.nodes.values()].map((node) => [node.name, node.appProperties]));
    expect(described).not.toMatch(/secret_account|1800000000|\.png|\.mp4|Image|Video|sqlite/);
    for (const file of driveFiles()) {
      expect(file.mimeType).toBe("application/octet-stream");
      expect(file.data.subarray(0, 4).toString("latin1")).toBe("GBXE");
      expect(file.data.includes(photo.subarray(0, 64))).toBe(false);
      expect(file.data.includes(video.subarray(0, 64))).toBe(false);
    }
    // The key stays on the PC.
    const stored = JSON.parse(await readFile(join(homeDir, "drive-key.json"), "utf8")) as { keys: [{ secret: string }] };
    for (const node of drive.nodes.values()) {
      expect(node.data.includes(Buffer.from(stored.keys[0].secret, "base64"))).toBe(false);
    }
    expect(described).not.toContain(stored.keys[0].secret);

    await forgetEverythingRemembered();
    await removeLocal("secret_account");
    await sync();
    const items = await listAccountMedia("secret_account", true);
    expect(items.map((item) => [item.path, item.size, item.remote]).sort()).toEqual([
      ["Image/1800000000000_1.png", photo.length, true],
      ["Video/2026/1800000000001_1.mp4", video.length, true],
    ]);
    const [entry] = (await listDriveAccountFiles("secret_account")).filter((file) => file.kind === "image");
    expect(entry).toMatchObject({ width: 1200, height: 800 });

    expect((await bytesOf(await get("secret_account", "Image/1800000000000_1.png"))).equals(photo)).toBe(true);
    const path = "Video/2026/1800000000001_1.mp4";
    expect((await bytesOf(await get("secret_account", path))).equals(video)).toBe(true);
  });

  it("seeks with one ranged request per 2 MB chunk and never fetches a header first", async () => {
    const video = randomBytes(5 * MB);
    await addFile("acct_v", "Video/501_1.mp4", video);
    await createDriveKey();
    await connect(["acct_v"]);
    await sync();
    await removeLocal("acct_v");
    drive.mediaRanges = [];

    const read = async (start: number, end: number) => {
      const response = await get("acct_v", "Video/501_1.mp4", { range: `bytes=${start}-${end}` });
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe(`bytes ${start}-${end}/${video.length}`);
      expect((await bytesOf(response)).equals(video.subarray(start, end + 1))).toBe(true);
    };

    await read(2_500_000, 2_504_095);
    // Chunk 1 is blocks 32..63, asked for as one range of the encrypted file.
    expect(drive.mediaRanges).toEqual([`bytes=${HEADER + 32 * STRIDE}-${HEADER + 64 * STRIDE - 1}`]);
    await read(2_508_000, 2_600_000);
    expect(drive.mediaRanges).toHaveLength(1);

    // Across a block boundary, across a chunk boundary, and the file's last bytes.
    await read(65_536 - 10, 65_536 + 10);
    expect(drive.mediaRanges).toHaveLength(2);
    await read(CHUNK - 100, CHUNK + 100);
    expect(drive.mediaRanges).toHaveLength(2);
    await read(video.length - 4096, video.length - 1);
    expect(drive.mediaRanges).toHaveLength(3);

    await clearDriveCache();
    const [entry] = await listDriveAccountFiles("acct_v");
    expect((await readFile(await getCachedOrFetchDriveFile(entry!))).equals(video)).toBe(true);
  });

  it("carries its own preview, fetched with one small request", async () => {
    await addFile("acct_t", "Image/100_1.png", photo);
    await addFile("acct_t", "Video/101_1.mp4", randomBytes(3 * MB));
    // The poster the desktop grid or the warmer would already have made for this video.
    const { size, mtimeMs } = await stat(join(mediaRoot, "acct_t", "Video", "101_1.mp4"));
    await savePoster(join(mediaRoot, "acct_t", "Video", "101_1.mp4"), { size, mtimeMs }, await sharp(photo).resize(480).png().toBuffer());
    await createDriveKey();
    await connect(["acct_t"]);
    await sync();
    await removeLocal("acct_t");
    const entries = await listDriveAccountFiles("acct_t");

    for (const path of ["Image/100_1.png", "Video/101_1.mp4"]) {
      const { thumbBytes } = entries.find((entry) => entry.path === path)!.sealed!;
      expect(thumbBytes).toBeGreaterThan(0);
      drive.mediaRanges = [];
      const response = await get("acct_t", path, { thumb: 480 });
      expect(response.status).toBe(200);
      expect(await sharp(await bytesOf(response)).metadata()).toMatchObject({ format: "webp", width: 480, height: 320 });
      expect(drive.mediaRanges).toEqual([`bytes=${HEADER}-${HEADER + thumbBytes - 1}`]);
      await get("acct_t", path, { thumb: 480 });
      expect(drive.mediaRanges).toHaveLength(1);
    }
    const small = await get("acct_t", "Image/100_1.png", { thumb: 240 });
    expect(await sharp(await bytesOf(small)).metadata()).toMatchObject({ width: 240 });
  });

  it("rejects bytes changed on Drive without serving any of them", async () => {
    const video = randomBytes(5 * MB);
    await addFile("acct_x", "Video/501_1.mp4", video);
    await createDriveKey();
    await connect(["acct_x"]);
    await sync();
    const node = onlyFile();
    node.data = Buffer.from(node.data);
    node.data[HEADER + 32 * STRIDE + 100]! ^= 1;
    await removeLocal("acct_x");

    expect((await get("acct_x", "Video/501_1.mp4", { range: "bytes=0-4095" })).status).toBe(206);
    const damaged = await get("acct_x", "Video/501_1.mp4", { range: `bytes=${CHUNK}-${CHUNK + 4095}` });
    expect(damaged.status).toBe(502);
    expect(await damaged.json()).toMatchObject({ error: expect.stringContaining("damaged or was changed") });
    // The whole file stops at the changed chunk instead of ending as if it were complete.
    await expect((await get("acct_x", "Video/501_1.mp4")).arrayBuffer()).rejects.toThrow();

    await clearDriveCache();
    const [entry] = await listDriveAccountFiles("acct_x");
    await expect(getCachedOrFetchDriveFile(entry!)).rejects.toThrow(/damaged or was changed/);
    expect(await readdir(join(homeDir, "drive-cache", "files"))).toEqual([]);
  });

  it("rejects a changed preview and uploads again over a copy that was cut short", async () => {
    await addFile("acct_x", "Image/100_1.png", photo);
    await createDriveKey();
    await connect(["acct_x"]);
    await sync();
    const node = onlyFile();
    node.data = Buffer.from(node.data);
    node.data[HEADER + 20]! ^= 1;
    await clearDriveCache();
    await removeLocal("acct_x");
    expect((await get("acct_x", "Image/100_1.png", { thumb: 480 })).status).toBe(502);

    node.data = node.data.subarray(0, node.data.length - 1);
    await addFile("acct_x", "Image/100_1.png", photo);
    await sync();
    expect(drive.uploadCount).toBe(2);
  });

  it("asks for the key instead of guessing, and accepts only the right one", async () => {
    await addFile("acct_k", "Image/100_1.png", photo);
    await createDriveKey();
    const code = await getDriveRecoveryCode();
    await connect(["acct_k"]);
    await sync();

    // A second PC: same Drive and same local files, but no key.
    await forgetEverythingRemembered();
    await rm(join(homeDir, "drive-key.json"));
    const locked = await sync();
    expect(locked.encryption).toMatchObject({ keyId: null, lockedFolders: 1 });
    expect(describeDriveStatus(locked).headline).toBe("Encrypted files on Drive need their key.");
    expect(await listDriveAccounts()).toEqual([]);
    expect(drive.uploadCount).toBe(1);

    await expect(addDriveKey(`${code.slice(0, -1)}${code.endsWith("2") ? "3" : "2"}`)).rejects.toThrow(/isn't right/);
    expect((await getDriveKeyStatus()).keyId).toBeNull();

    // Nothing is selected while the wrong key is in: it would rightly upload the local files again.
    await saveDriveSettings({ accounts: [] });
    await addDriveKey(recoveryCodeOf(randomBytes(32)));
    const wrong = await sync();
    expect(wrong.encryption.lockedFolders).toBe(1);
    expect(describeDriveStatus(wrong).headline).toBe("Some files on Drive need another key.");

    await addDriveKey(code);
    await saveDriveSettings({ accounts: ["acct_k"] });
    const unlocked = await sync();
    expect(unlocked.encryption).toMatchObject({ lockedFolders: 0, saved: true });
    expect(await listDriveAccountFiles("acct_k")).toHaveLength(1);
    expect(drive.uploadCount).toBe(1);

    // The key file goes away after the files were listed.
    await rm(join(homeDir, "drive-key.json"));
    await removeLocal("acct_k");
    const refused = await get("acct_k", "Image/100_1.png");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining("a key this PC doesn't have") });
    expect((await get("acct_k", "Image/100_1.png", { thumb: 480 })).status).toBe(403);
  });

  it("never writes over a key file it can't read", async () => {
    await mkdir(homeDir, { recursive: true });
    await writeFile(join(homeDir, "drive-key.json"), "{ half a file");
    await expect(createDriveKey()).rejects.toThrow(/damaged/);
    await expect(addDriveKey(recoveryCodeOf(randomBytes(32)))).rejects.toThrow(/damaged/);
    expect(await readFile(join(homeDir, "drive-key.json"), "utf8")).toBe("{ half a file");

    await addFile("acct_a", "Image/100_1.png", photo);
    await connect(["acct_a"]);
    const status = await sync();
    expect(status.encryption.error).toMatch(/damaged/);
    expect(describeDriveStatus(status).headline).toBe("The encryption key can't be read.");
    expect(drive.uploadCount).toBe(0);
  });

  it("reads plain copies from before beside encrypted ones, without uploading them again", async () => {
    const older = randomBytes(3 * MB);
    await saveDriveEncryption(false);
    await addFile("acct_m", "Video/100_1.mp4", older);
    await connect(["acct_m"]);
    await sync();

    await saveDriveEncryption(true);
    await createDriveKey();
    await addFile("acct_m", "Image/101_1.png", photo);
    await sync();
    expect(drive.uploadCount).toBe(2);
    expect(driveFiles().map((node) => node.data.equals(older)).filter(Boolean)).toHaveLength(1);

    await forgetEverythingRemembered();
    await removeLocal("acct_m");
    await sync();
    expect((await listDriveAccounts()).map((account) => account.account)).toEqual(["acct_m"]);
    const files = await listDriveAccountFiles("acct_m");
    expect(files.map((file) => [file.path, Boolean(file.sealed)]).sort()).toEqual([
      ["Image/101_1.png", true],
      ["Video/100_1.mp4", false],
    ]);
    const seek = await get("acct_m", "Video/100_1.mp4", { range: "bytes=2500000-2500099" });
    expect((await bytesOf(seek)).equals(older.subarray(2_500_000, 2_500_100))).toBe(true);
    expect(drive.mediaRanges).toEqual([`bytes=${CHUNK}-${older.length - 1}`]);
    expect((await bytesOf(await get("acct_m", "Image/101_1.png"))).equals(photo)).toBe(true);
  });

  const uploadsStarted = () =>
    drive.requests.filter((r) => r.method === "POST" && r.url.includes("uploadType=resumable")).length;

  async function interrupted(video: Buffer): Promise<void> {
    await addFile("acct_r", "Video/300_1.mp4", video);
    await createDriveKey();
    await connect(["acct_r"]);
    drive.failChunkAt = 4 * MB;
    expect((await sync()).state).toBe("error");
    await stopDriveEngine();
    clearDriveSingletons();
    drive.requests = [];
  }

  async function readBack(video: Buffer): Promise<void> {
    await removeLocal("acct_r");
    expect((await bytesOf(await get("acct_r", "Video/300_1.mp4"))).equals(video)).toBe(true);
  }

  it("continues an interrupted upload after a restart with the same bytes", async () => {
    const video = randomBytes(9 * MB);
    await interrupted(video);
    expect((await sync()).state).toBe("idle");

    expect(uploadsStarted()).toBe(0);
    expect(drive.requests.filter((r) => r.method === "PUT")).toHaveLength(3);
    expect(JSON.parse(await readFile(join(homeDir, "drive-uploads.json"), "utf8"))).toEqual({});
    await readBack(video);
  });

  it("starts over with a new salt when Google no longer has the session", async () => {
    const video = randomBytes(9 * MB);
    await interrupted(video);
    const sessions = JSON.parse(await readFile(join(homeDir, "drive-uploads.json"), "utf8")) as Record<
      string,
      { seed: { salt: string } }
    >;
    const firstSalt = Buffer.from(Object.values(sessions)[0]!.seed.salt, "base64");
    drive.sessions.clear();
    expect((await sync()).state).toBe("idle");

    expect(uploadsStarted()).toBe(1);
    expect(onlyFile().data.subarray(32, HEADER).equals(firstSalt)).toBe(false);
    await readBack(video);
  });

  it("renames an encrypted account without uploading again or naming it in the clear", async () => {
    await addFile("acct_old", "Image/100_1.png", photo);
    await createDriveKey();
    await connect(["acct_old"]);
    await sync();

    await moveAccountFolder("acct_old", "acct_renamed_to_something_longer_than_before");
    await sync();
    expect(drive.uploadCount).toBe(1);
    expect(drive.deleteCount).toBe(0);
    expect(driveFolders()).toHaveLength(2);
    expect(JSON.stringify(driveFolders().map((node) => [node.name, node.appProperties]))).not.toMatch(/acct_/);

    await forgetEverythingRemembered();
    await removeLocal("acct_renamed_to_something_longer_than_before");
    await sync();
    expect((await listDriveAccounts()).map((account) => account.account)).toEqual([
      "acct_renamed_to_something_longer_than_before",
    ]);
  });
});
