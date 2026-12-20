import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { describeDriveStatus } from "@grabberx/shared/lib/drive";
import { phoneActionSchema } from "@grabberx/shared/lib/mobile-actions";
import { clearDriveCache, getCachedOrFetchDriveFile } from "@/server/drive/cache";
import { listDriveAccountFiles, listDriveAccounts } from "@/server/drive/catalog";
import { phoneDriveView } from "@/server/drive/commands";
import { recoveryCodeOf } from "@/server/drive/crypto";
import { stopDriveEngine } from "@/server/drive/engine";
import { addDriveKey, createDriveKey, getDriveKeyStatus, getDriveRecoveryCode, markDriveKeySaved } from "@/server/drive/keys";
import { getDriveSettings, saveDriveEncryption, saveDriveSettings } from "@/server/drive/settings";
import { listAccountMedia } from "@/server/gallery-media";
import { moveAccountFolder } from "@/server/library";
import { savePoster } from "@/server/thumbs";
import { bytesOf, clearDriveSingletons, connect, media, sync, uploadsStarted, driveSandbox } from "@/test/fake-drive";
import { put } from "@/test/kit";

const MB = 1024 * 1024;
const CHUNK = 2 * MB;
const HEADER = 64;
const STRIDE = 64 * 1024 + 16;
const FOLDER = "application/vnd.google-apps.folder";

const box = driveSandbox();
let photo: Buffer;

beforeAll(async () => {
  // Noise, so that the picture is bigger than its preview.
  const [width, height] = [1200, 800];
  photo = await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).png().toBuffer();
});

const addFile = (account: string, path: string, data: Buffer) => put(box.media, `${account}/${path}`, data);
const nodes = () => [...box.drive.nodes.values()];
const driveFiles = () => nodes().filter((node) => node.mimeType !== FOLDER);
const driveFolders = () => nodes().filter((node) => node.mimeType === FOLDER);
const onlyFile = () => {
  expect(driveFiles()).toHaveLength(1);
  return driveFiles()[0]!;
};
const readBytes = async (account: string, path: string) => bytesOf(await media(account, path));
const names = async () => (await listDriveAccounts()).map((account) => account.account);

/** What a PC that has never seen these files knows: nothing but what Drive and the key file tell it. */
async function forgetEverythingRemembered(): Promise<void> {
  await stopDriveEngine();
  await rm(join(box.home, "drive-index.json"), { force: true });
  await clearDriveCache();
  clearDriveSingletons();
  box.drive.mediaRanges = [];
}

/** Removes the local copies, so that the app has to go to Drive for them. */
const removeLocal = (account: string) => rm(join(box.media, account), { recursive: true, force: true });

/** An account with these files, a key, and one finished sync. */
async function synced(account: string, files: Record<string, Buffer>) {
  for (const [path, data] of Object.entries(files)) await addFile(account, path, data);
  await createDriveKey();
  await markDriveKeySaved();
  await connect(box.drive, [account]);
  return sync();
}

describe("Google Drive encryption", () => {
  it("is on by default and uploads nothing until there is a key", async () => {
    expect((await getDriveSettings()).encrypt).toBe(true);
    await addFile("acct_a", "Image/100_1.png", photo);
    await connect(box.drive, ["acct_a"]);

    const waiting = await sync();
    expect(waiting.state).toBe("idle");
    expect(box.drive.uploadCount).toBe(0);
    // Not even the account's folder: its name would already say too much.
    expect(driveFolders().map((folder) => folder.name)).toEqual(["grabberX"]);
    expect(waiting.encryption).toMatchObject({ on: true, keyId: null, lockedFolders: 0 });
    expect(waiting.accounts[0]).toMatchObject({ account: "acct_a", pendingUploads: 1 });
    expect(describeDriveStatus(waiting).headline).toBe("Set up encryption to start uploading.");
    expect((await phoneDriveView()).detail).toBe("Set it up on the PC, in Settings → Drive.");

    await createDriveKey();
    // A key whose recovery code isn't saved yet uploads nothing either: lose this PC and the backup couldn't be opened.
    const unsaved = await sync();
    expect(box.drive.uploadCount).toBe(0);
    expect(describeDriveStatus(unsaved).headline).toBe("Save your recovery key to start uploading.");
    expect((await phoneDriveView()).headline).toBe("Uploads are waiting for the recovery key to be saved.");

    await markDriveKeySaved();
    const after = await sync();
    expect(box.drive.uploadCount).toBe(1);
    expect(after.encryption.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(after.accounts[0]).toMatchObject({ state: "synced", pendingUploads: 0 });
  });

  it("can't be turned off by a phone", () => {
    expect(phoneActionSchema.safeParse({ action: "drive.save", patch: { encrypt: false } }).success).toBe(false);
  });

  it("tells Drive neither names nor contents, and another PC with the key reads it all back", async () => {
    const video = randomBytes(5 * MB + 123);
    const image = "Image/1800000000000_1.png";
    const clip = "Video/2026/1800000000001_1.mp4";
    const status = await synced("secret_account", {
      [image]: photo,
      [clip]: video,
      "archive.sqlite3": Buffer.from("SQLite format 3"),
      "Image/1800000000002_1.jpg.part": Buffer.from("partial"),
    });
    expect(status.state).toBe("idle");

    expect(driveFiles()).toHaveLength(2);
    const described = JSON.stringify(nodes().map((node) => [node.name, node.appProperties]));
    expect(described).not.toMatch(/secret_account|1800000000|\.png|\.mp4|Image|Video|sqlite/);
    for (const file of driveFiles()) {
      expect(file.mimeType).toBe("application/octet-stream");
      expect(file.data.subarray(0, 4).toString("latin1")).toBe("GBXE");
      expect(file.data.includes(photo.subarray(0, 64))).toBe(false);
      expect(file.data.includes(video.subarray(0, 64))).toBe(false);
    }
    // The key stays on the PC.
    const stored = JSON.parse(await readFile(join(box.home, "drive-key.json"), "utf8")) as { keys: [{ secret: string }] };
    for (const node of nodes()) expect(node.data.includes(Buffer.from(stored.keys[0].secret, "base64"))).toBe(false);
    expect(described).not.toContain(stored.keys[0].secret);

    await forgetEverythingRemembered();
    await removeLocal("secret_account");
    await sync();
    const items = await listAccountMedia("secret_account", true);
    expect(items.map((item) => [item.path, item.size, item.remote]).sort()).toEqual([
      [image, photo.length, true],
      [clip, video.length, true],
    ]);
    const [entry] = (await listDriveAccountFiles("secret_account")).filter((file) => file.kind === "image");
    expect(entry).toMatchObject({ width: 1200, height: 800 });
    expect((await readBytes("secret_account", image)).equals(photo)).toBe(true);
    expect((await readBytes("secret_account", clip)).equals(video)).toBe(true);
  });

  it("seeks with one ranged request per 2 MB chunk and never fetches a header first", async () => {
    const video = randomBytes(5 * MB);
    await synced("acct_v", { "Video/501_1.mp4": video });
    await removeLocal("acct_v");
    box.drive.mediaRanges = [];

    const read = async (start: number, end: number, requests: number) => {
      const response = await media("acct_v", "Video/501_1.mp4", { range: `bytes=${start}-${end}` });
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe(`bytes ${start}-${end}/${video.length}`);
      expect((await bytesOf(response)).equals(video.subarray(start, end + 1))).toBe(true);
      expect(box.drive.mediaRanges).toHaveLength(requests);
    };

    await read(2_500_000, 2_504_095, 1);
    // Chunk 1 is blocks 32..63, asked for as one range of the encrypted file.
    expect(box.drive.mediaRanges).toEqual([`bytes=${HEADER + 32 * STRIDE}-${HEADER + 64 * STRIDE - 1}`]);
    await read(2_508_000, 2_600_000, 1);
    // Across a block boundary, across a chunk boundary, and the file's last bytes.
    await read(65_536 - 10, 65_536 + 10, 2);
    await read(CHUNK - 100, CHUNK + 100, 2);
    await read(video.length - 4096, video.length - 1, 3);

    await clearDriveCache();
    const [entry] = await listDriveAccountFiles("acct_v");
    expect((await readFile(await getCachedOrFetchDriveFile(entry!))).equals(video)).toBe(true);
  });

  it("carries its own preview, fetched with one small request", async () => {
    await addFile("acct_t", "Image/100_1.png", photo);
    await addFile("acct_t", "Video/101_1.mp4", randomBytes(3 * MB));
    // The poster the desktop grid or the warmer would already have made for this video.
    const clip = join(box.media, "acct_t", "Video", "101_1.mp4");
    const { size, mtimeMs } = await stat(clip);
    await savePoster(clip, { size, mtimeMs }, await sharp(photo).resize(480).png().toBuffer());
    await synced("acct_t", {});
    await removeLocal("acct_t");
    const entries = await listDriveAccountFiles("acct_t");

    for (const path of ["Image/100_1.png", "Video/101_1.mp4"]) {
      const { thumbBytes } = entries.find((entry) => entry.path === path)!.sealed!;
      expect(thumbBytes).toBeGreaterThan(0);
      box.drive.mediaRanges = [];
      const response = await media("acct_t", path, { thumb: 480 });
      expect(response.status).toBe(200);
      expect(await sharp(await bytesOf(response)).metadata()).toMatchObject({ format: "webp", width: 480, height: 320 });
      expect(box.drive.mediaRanges).toEqual([`bytes=${HEADER}-${HEADER + thumbBytes - 1}`]);
      await media("acct_t", path, { thumb: 480 });
      expect(box.drive.mediaRanges).toHaveLength(1);
    }
    const small = await media("acct_t", "Image/100_1.png", { thumb: 240 });
    expect(await sharp(await bytesOf(small)).metadata()).toMatchObject({ width: 240 });
  });

  it("rejects bytes changed on Drive without serving any of them", async () => {
    await synced("acct_x", { "Video/501_1.mp4": randomBytes(5 * MB) });
    const node = onlyFile();
    node.data = Buffer.from(node.data);
    node.data[HEADER + 32 * STRIDE + 100]! ^= 1;
    await removeLocal("acct_x");
    const get = (range?: string) => media("acct_x", "Video/501_1.mp4", { range });

    expect((await get("bytes=0-4095")).status).toBe(206);
    const damaged = await get(`bytes=${CHUNK}-${CHUNK + 4095}`);
    expect(damaged.status).toBe(502);
    expect(await damaged.json()).toMatchObject({ error: expect.stringContaining("damaged or was changed") });
    // The whole file stops at the changed chunk instead of ending as if it were complete.
    await expect((await get()).arrayBuffer()).rejects.toThrow();

    await clearDriveCache();
    const [entry] = await listDriveAccountFiles("acct_x");
    await expect(getCachedOrFetchDriveFile(entry!)).rejects.toThrow(/damaged or was changed/);
    expect(await readdir(join(box.home, "drive-cache", "files"))).toEqual([]);
  });

  it("rejects a changed preview and uploads again over a copy that was cut short", async () => {
    await synced("acct_x", { "Image/100_1.png": photo });
    const node = onlyFile();
    node.data = Buffer.from(node.data);
    node.data[HEADER + 20]! ^= 1;
    await clearDriveCache();
    await removeLocal("acct_x");
    expect((await media("acct_x", "Image/100_1.png", { thumb: 480 })).status).toBe(502);

    node.data = node.data.subarray(0, node.data.length - 1);
    await addFile("acct_x", "Image/100_1.png", photo);
    await sync();
    expect(box.drive.uploadCount).toBe(2);
  });

  it("asks for the key instead of guessing, and accepts only the right one", async () => {
    await addFile("acct_k", "Image/100_1.png", photo);
    await createDriveKey();
    await markDriveKeySaved();
    const code = await getDriveRecoveryCode();
    await connect(box.drive, ["acct_k"]);
    await sync();

    // A second PC: same Drive and same local files, but no key.
    await forgetEverythingRemembered();
    await rm(join(box.home, "drive-key.json"));
    const locked = await sync();
    expect(locked.encryption).toMatchObject({ keyId: null, lockedFolders: 1 });
    expect(describeDriveStatus(locked).headline).toBe("Encrypted files on Drive need their key.");
    expect(await listDriveAccounts()).toEqual([]);
    expect(box.drive.uploadCount).toBe(1);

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
    expect((await sync()).encryption).toMatchObject({ lockedFolders: 0, saved: true });
    expect(await listDriveAccountFiles("acct_k")).toHaveLength(1);
    expect(box.drive.uploadCount).toBe(1);

    // The key file goes away after the files were listed.
    await rm(join(box.home, "drive-key.json"));
    await removeLocal("acct_k");
    const refused = await media("acct_k", "Image/100_1.png");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining("a key this PC doesn't have") });
    expect((await media("acct_k", "Image/100_1.png", { thumb: 480 })).status).toBe(403);
  });

  it("never writes over a key file it can't read", async () => {
    await mkdir(box.home, { recursive: true });
    await writeFile(join(box.home, "drive-key.json"), "{ half a file");
    await expect(createDriveKey()).rejects.toThrow(/damaged/);
    await expect(addDriveKey(recoveryCodeOf(randomBytes(32)))).rejects.toThrow(/damaged/);
    expect(await readFile(join(box.home, "drive-key.json"), "utf8")).toBe("{ half a file");

    await addFile("acct_a", "Image/100_1.png", photo);
    await connect(box.drive, ["acct_a"]);
    const status = await sync();
    expect(status.encryption.error).toMatch(/damaged/);
    expect(describeDriveStatus(status).headline).toBe("The encryption key can't be read.");
    expect(box.drive.uploadCount).toBe(0);
  });

  it("reads plain copies from before beside encrypted ones, without uploading them again", async () => {
    const older = randomBytes(3 * MB);
    await saveDriveEncryption(false);
    await addFile("acct_m", "Video/100_1.mp4", older);
    await connect(box.drive, ["acct_m"]);
    await sync();

    await saveDriveEncryption(true);
    await createDriveKey();
    await markDriveKeySaved();
    await addFile("acct_m", "Image/101_1.png", photo);
    await sync();
    expect(box.drive.uploadCount).toBe(2);
    expect(driveFiles().filter((node) => node.data.equals(older))).toHaveLength(1);

    await forgetEverythingRemembered();
    await removeLocal("acct_m");
    await sync();
    expect(await names()).toEqual(["acct_m"]);
    const files = await listDriveAccountFiles("acct_m");
    expect(files.map((file) => [file.path, Boolean(file.sealed)]).sort()).toEqual([
      ["Image/101_1.png", true],
      ["Video/100_1.mp4", false],
    ]);
    const seek = await media("acct_m", "Video/100_1.mp4", { range: "bytes=2500000-2500099" });
    expect((await bytesOf(seek)).equals(older.subarray(2_500_000, 2_500_100))).toBe(true);
    expect(box.drive.mediaRanges).toEqual([`bytes=${CHUNK}-${older.length - 1}`]);
    expect((await readBytes("acct_m", "Image/101_1.png")).equals(photo)).toBe(true);
  });

  it("sends small files sealed in one request each, several at once, and reads them all back", async () => {
    const small = await sharp(photo).resize(60).png().toBuffer();
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, n) => [`Image/${2020 + (n % 2)}/${100 + n}_1.png`, Buffer.concat([small, randomBytes(50 + n)])]),
    );
    // Previews are made one at a time, so the uploads only overlap when Drive takes longer than that, as it does.
    box.drive.delayMs = 60;
    await synced("acct_p", files);
    expect([uploadsStarted(box.drive, "multipart"), uploadsStarted(box.drive)]).toEqual([12, 0]);
    expect(box.drive.sending.most).toBeGreaterThan(1);
    // One flat folder for the account, whatever its folders are here.
    expect(driveFolders()).toHaveLength(2);
    expect(new Set(driveFiles().map((node) => node.data.subarray(32, HEADER).toString("hex"))).size).toBe(12);
    await forgetEverythingRemembered();
    await removeLocal("acct_p");
    await sync();
    for (const [path, data] of Object.entries(files)) expect((await readBytes("acct_p", path)).equals(data), path).toBe(true);
  });

  async function interrupted(video: Buffer): Promise<void> {
    await addFile("acct_r", "Video/300_1.mp4", video);
    await createDriveKey();
    await markDriveKeySaved();
    await connect(box.drive, ["acct_r"]);
    box.drive.failChunkAt = 8 * MB;
    expect((await sync()).state).toBe("error");
    await stopDriveEngine();
    clearDriveSingletons();
    box.drive.requests = [];
  }

  async function readBack(video: Buffer): Promise<void> {
    await removeLocal("acct_r");
    expect((await readBytes("acct_r", "Video/300_1.mp4")).equals(video)).toBe(true);
  }

  it("continues an interrupted upload after a restart with the same bytes", async () => {
    const video = randomBytes(17 * MB);
    await interrupted(video);
    expect((await sync()).state).toBe("idle");
    expect(uploadsStarted(box.drive)).toBe(0);
    expect(box.drive.requests.filter((r) => r.method === "PUT")).toHaveLength(3);
    expect(JSON.parse(await readFile(join(box.home, "drive-uploads.json"), "utf8"))).toEqual({});
    await readBack(video);
  });

  it("starts over with a new salt when Google no longer has the session", async () => {
    const video = randomBytes(9 * MB);
    await interrupted(video);
    const sessions = JSON.parse(await readFile(join(box.home, "drive-uploads.json"), "utf8")) as Record<
      string,
      { seed: { salt: string } }
    >;
    const firstSalt = Buffer.from(Object.values(sessions)[0]!.seed.salt, "base64");
    box.drive.sessions.clear();
    expect((await sync()).state).toBe("idle");
    expect(uploadsStarted(box.drive)).toBe(1);
    expect(onlyFile().data.subarray(32, HEADER).equals(firstSalt)).toBe(false);
    await readBack(video);
  });

  it("renames an encrypted account without uploading again or naming it in the clear", async () => {
    await synced("acct_old", { "Image/100_1.png": photo });
    const renamed = "acct_renamed_to_something_longer_than_before";
    await moveAccountFolder("acct_old", renamed);
    await sync();
    expect([box.drive.uploadCount, box.drive.deleteCount]).toEqual([1, 0]);
    expect(driveFolders()).toHaveLength(2);
    expect(JSON.stringify(driveFolders().map((node) => [node.name, node.appProperties]))).not.toMatch(/acct_/);

    await forgetEverythingRemembered();
    await removeLocal(renamed);
    await sync();
    expect(await names()).toEqual([renamed]);
  });
});
