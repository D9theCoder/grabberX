import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as mediaGet } from "@/app/api/media/route";
import { deleteFile } from "@/app/library/[account]/actions";
import { isDriveSyncableFile } from "@grabberx/shared/lib/drive";
import { DEFAULT_OFFLINE_SETTINGS } from "@grabberx/shared/lib/offline";
import { cancelDriveSignIn, getDriveAuthPublic } from "@/server/drive/auth";
import { clearDriveCache, getDriveCacheBytes } from "@/server/drive/cache";
import { listDriveAccountFiles, listDriveAccounts } from "@/server/drive/catalog";
import { uploadDriveFile } from "@/server/drive/client";
import { getDriveEngine, startDriveEngineIfEnabled, stopDriveEngine } from "@/server/drive/engine";
import { getDriveSettings, saveDriveEncryption, saveDriveSettings } from "@/server/drive/settings";
import { recycleAccountFiles } from "@/server/file-commands";
import { listAccountMedia } from "@/server/gallery-media";
import { listAccounts, moveAccountFolder } from "@/server/library";
import { updateAccountFolder, updateAccountFolders } from "@/server/library-commands";
import { getOfflineIndexSnapshot } from "@/server/offline/index";
import { Scheduler } from "@/server/scheduler";
import { getSettings } from "@/server/store";
import { UpdateChecker } from "@/server/update-check";
import {
  clearDriveSingletons,
  createDriveSandbox,
  FakeDriveServer,
  removeDriveSandbox,
  signInViaLoopback,
} from "@/test/fake-drive";
import type { DriveSandbox } from "@/test/fake-drive";

let sandbox: DriveSandbox | null = null;
let mediaRoot = "";
let homeDir = "";
let fakeDrive: FakeDriveServer;
let samplePng: Buffer;

beforeAll(async () => {
  samplePng = await sharp({
    create: { width: 32, height: 24, channels: 4, background: { r: 60, g: 120, b: 220, alpha: 1 } },
  })
    .png()
    .toBuffer();

  fakeDrive = new FakeDriveServer();
  await fakeDrive.start();
});

afterAll(async () => {
  await stopDriveEngine();
  cancelDriveSignIn();
  await fakeDrive.stop();
  await removeDriveSandbox(sandbox);
});

beforeEach(async () => {
  await stopDriveEngine();
  cancelDriveSignIn();
  await removeDriveSandbox(sandbox);
  sandbox = await createDriveSandbox(fakeDrive);
  ({ mediaRoot, homeDir } = sandbox);
  // Plain uploads are what Drive already holds from before; encrypted.test.ts covers the encrypted ones.
  await saveDriveEncryption(false);
});

describe("Google Drive sync (experimental)", () => {
  it("is off by default and makes zero network requests while disabled", async () => {
    const settings = await getDriveSettings();
    expect(settings.enabled).toBe(false);
    expect(settings.accounts).toEqual([]);

    await startDriveEngineIfEnabled();
    await listAccounts();
    const res = await mediaGet(new Request("http://127.0.0.1/api/media?account=remote_only&path=Image/1.png"));
    expect(res.status).toBe(404);
    expect(fakeDrive.requests).toHaveLength(0);
  });

  it("refuses archive.sqlite3, journals, .part files, and non-media files everywhere", async () => {
    expect(isDriveSyncableFile("archive.sqlite3")).toBe(false);
    expect(isDriveSyncableFile("ARCHIVE.SQLITE3")).toBe(false);
    expect(isDriveSyncableFile("archive.sqlite3-wal")).toBe(false);
    expect(isDriveSyncableFile("archive.sqlite3-shm")).toBe(false);
    expect(isDriveSyncableFile("12345_1.jpg.part")).toBe(false);
    expect(isDriveSyncableFile(".hidden.jpg")).toBe(false);
    expect(isDriveSyncableFile("metadata.json")).toBe(false);
    expect(isDriveSyncableFile("12345_1.jpg")).toBe(true);
    expect(isDriveSyncableFile("12345_1.mp4")).toBe(true);

    const dbPath = join(mediaRoot, "archive.sqlite3");
    await writeFile(dbPath, "sqlite-header");
    await expect(
      uploadDriveFile({
        filePath: dbPath,
        name: "archive.sqlite3",
        parentId: "folder-1",
        mimeType: "application/octet-stream",
        size: 13,
        mtimeMs: Date.now(),
        appProperties: { gatherPath: "archive.sqlite3" },
      }),
    ).rejects.toThrow(/Refusing to upload/);
  });

  it("completes OAuth 2.0 + PKCE loopback sign-in and stores tokens only in GATHER_HOME", async () => {
    await signInViaLoopback(fakeDrive);
    const pub = await getDriveAuthPublic();
    expect(pub.connected).toBe(true);
    expect(pub.email).toBe("owner@example.com");
    expect(pub.hasClientId).toBe(true);
    expect(pub.hasClientSecret).toBe(true);
    expect(pub.signingIn).toBe(false);
    // Tokens/secrets are never exposed in public auth summary.
    expect(JSON.stringify(pub)).not.toContain("access-token-1");
    expect(JSON.stringify(pub)).not.toContain("refresh-token-1");
    expect(JSON.stringify(pub)).not.toContain("test-secret");

    const authJson = await readFile(join(homeDir, "drive-auth.json"), "utf8");
    expect(authJson).toContain("refresh-token-1");
  });

  it("uploads only selected accounts, skips archive.sqlite3 and already-uploaded files, resumes after restart, and never deletes", async () => {
    await mkdir(join(mediaRoot, "acct_sync", "Image"), { recursive: true });
    await mkdir(join(mediaRoot, "acct_skip", "Image"), { recursive: true });
    const archiveOriginal = Buffer.from("SQLite format 3\0important-archive-data");
    await writeFile(join(mediaRoot, "acct_sync", "archive.sqlite3"), archiveOriginal);
    await writeFile(join(mediaRoot, "acct_sync", "Image", "100_1.png"), samplePng);
    await writeFile(join(mediaRoot, "acct_sync", "Image", "100_2.jpg.part"), "partial");
    await writeFile(join(mediaRoot, "acct_skip", "Image", "200_1.png"), samplePng);

    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: ["acct_sync"] });

    const status1 = await getDriveEngine().syncNow();
    expect(status1.state).toBe("idle");
    expect(fakeDrive.uploadCount).toBe(1);
    expect(fakeDrive.deleteCount).toBe(0);

    // Verify archive.sqlite3 was never uploaded and was not modified on disk.
    const uploadedNames = [...fakeDrive.nodes.values()].map((n) => n.name);
    expect(uploadedNames).toContain("100_1.png");
    expect(uploadedNames).not.toContain("archive.sqlite3");
    expect(uploadedNames).not.toContain("100_2.jpg.part");
    expect(uploadedNames).not.toContain("200_1.png");
    expect(await readFile(join(mediaRoot, "acct_sync", "archive.sqlite3"))).toEqual(archiveOriginal);

    // Second sync pass skips what is already uploaded.
    await getDriveEngine().syncNow();
    expect(fakeDrive.uploadCount).toBe(1);

    // Simulate process restart: wipe in-memory singletons, add one new file, sync again.
    await stopDriveEngine();
    clearDriveSingletons();
    await writeFile(join(mediaRoot, "acct_sync", "Image", "101_1.png"), samplePng);
    const statusAfterRestart = await getDriveEngine().syncNow();
    expect(statusAfterRestart.state).toBe("idle");
    expect(fakeDrive.uploadCount).toBe(2);
    expect(fakeDrive.deleteCount).toBe(0);

    const catalogFiles = await listDriveAccountFiles("acct_sync");
    expect(catalogFiles.map((f) => f.path).sort()).toEqual(["Image/100_1.png", "Image/101_1.png"]);
  });

  it("shows Drive-only accounts and files seamlessly with thumbnails, full viewing, chunk-cached video Range seeking, and cache clearing", async () => {
    await signInViaLoopback(fakeDrive);

    // Seed a remote-only account on Drive with a photo and a 5 MB synthetic video (spans 3 x 2 MB cache chunks).
    const rootFolder = fakeDrive.seedNode({
      name: "grabberX",
      mimeType: "application/vnd.google-apps.folder",
      parents: ["root"],
      data: Buffer.alloc(0),
    });
    const remoteAcctFolder = fakeDrive.seedNode({
      name: "cloud_artist",
      mimeType: "application/vnd.google-apps.folder",
      parents: [rootFolder.id],
      data: Buffer.alloc(0),
    });
    const imageFolder = fakeDrive.seedNode({
      name: "Image",
      mimeType: "application/vnd.google-apps.folder",
      parents: [remoteAcctFolder.id],
      data: Buffer.alloc(0),
    });
    const videoFolder = fakeDrive.seedNode({
      name: "Video",
      mimeType: "application/vnd.google-apps.folder",
      parents: [remoteAcctFolder.id],
      data: Buffer.alloc(0),
    });

    const photoNode = fakeDrive.seedNode({
      name: "500_1.png",
      mimeType: "image/png",
      parents: [imageFolder.id],
      data: samplePng,
      appProperties: { gatherPath: "Image/500_1.png", gatherWidth: "32", gatherHeight: "24" },
    });
    photoNode.thumbnailLink = `${fakeDrive.baseUrl}/thumb/${photoNode.id}`;

    // Build deterministic 5 MB video payload so any sought byte range can be verified exactly.
    const videoSize = 5 * 1024 * 1024;
    const videoPayload = Buffer.alloc(videoSize);
    for (let i = 0; i < videoSize; i += 4096) {
      videoPayload.writeUInt32BE(i, i);
    }
    fakeDrive.seedNode({
      name: "501_1.mp4",
      mimeType: "video/mp4",
      parents: [videoFolder.id],
      data: videoPayload,
      appProperties: { gatherPath: "Video/501_1.mp4", gatherWidth: "1280", gatherHeight: "720", gatherDuration: "12.5" },
    });

    await saveDriveSettings({ enabled: true, accounts: [] });
    await getDriveEngine().syncNow();

    // 1. Account appears in Library even with no local folder on disk.
    const accounts = await listAccounts();
    expect(accounts.some((a) => a.folder === "cloud_artist")).toBe(true);

    // 2. Gallery items appear marked `remote: true`.
    const items = await listAccountMedia("cloud_artist", true);
    expect(items).toHaveLength(2);
    expect(items.every((item) => item.remote === true)).toBe(true);

    // 3. Thumbnail request returns WebP and caches on disk.
    const thumbRes1 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png&thumb=480"));
    expect(thumbRes1.status).toBe(200);
    expect(thumbRes1.headers.get("content-type")).toBe("image/webp");
    const reqsAfterThumb1 = fakeDrive.requests.length;
    const thumbRes2 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png&thumb=480"));
    expect(thumbRes2.status).toBe(200);
    expect(fakeDrive.requests.length).toBe(reqsAfterThumb1);

    // 4. Full photo returns exact PNG bytes and caches on disk.
    const photoRes1 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png"));
    expect(photoRes1.status).toBe(200);
    expect(Buffer.from(await photoRes1.arrayBuffer())).toEqual(samplePng);
    const downloadsAfterPhoto1 = fakeDrive.mediaDownloadCount;
    const photoRes2 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png"));
    expect(photoRes2.status).toBe(200);
    expect(fakeDrive.mediaDownloadCount).toBe(downloadsAfterPhoto1);

    // 5. Video playback & seeking via HTTP Range (start + mid-file seek + cached re-seek).
    const rangeStart = await mediaGet(
      new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Video/501_1.mp4", {
        headers: { range: "bytes=0-4095" },
      }),
    );
    expect(rangeStart.status).toBe(206);
    expect(rangeStart.headers.get("content-range")).toBe(`bytes 0-4095/${videoSize}`);
    expect(Buffer.from(await rangeStart.arrayBuffer())).toEqual(videoPayload.subarray(0, 4096));

    // Seek past 2 MB boundary into chunk #1 (2,500,000..2,504,095).
    const seekOffset = 2_500_000;
    const seekEnd = seekOffset + 4095;
    const rangeSeek = await mediaGet(
      new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Video/501_1.mp4", {
        headers: { range: `bytes=${seekOffset}-${seekEnd}` },
      }),
    );
    expect(rangeSeek.status).toBe(206);
    expect(rangeSeek.headers.get("content-range")).toBe(`bytes ${seekOffset}-${seekEnd}/${videoSize}`);
    expect(Buffer.from(await rangeSeek.arrayBuffer())).toEqual(videoPayload.subarray(seekOffset, seekEnd + 1));

    // Seeking again inside the same 2 MB chunk hits local chunk cache with ZERO new Drive requests!
    const downloadsAfterSeek = fakeDrive.mediaDownloadCount;
    const rangeCached = await mediaGet(
      new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Video/501_1.mp4", {
        headers: { range: `bytes=${seekOffset + 8192}-${seekOffset + 12287}` },
      }),
    );
    expect(rangeCached.status).toBe(206);
    expect(Buffer.from(await rangeCached.arrayBuffer())).toEqual(videoPayload.subarray(seekOffset + 8192, seekOffset + 12288));
    expect(fakeDrive.mediaDownloadCount).toBe(downloadsAfterSeek);

    // 6. Local cache reports non-zero bytes and clears cleanly without touching Drive.
    expect(await getDriveCacheBytes()).toBeGreaterThan(0);
    await clearDriveCache();
    expect(await getDriveCacheBytes()).toBe(0);
    expect(fakeDrive.deleteCount).toBe(0);
  });

  const uploadsStarted = () => fakeDrive.requests.filter((r) => r.method === "POST" && r.url.includes("uploadType=resumable")).length;

  async function addFile(account: string, folder: string, name: string, data: Buffer): Promise<void> {
    await mkdir(join(mediaRoot, account, folder), { recursive: true });
    await writeFile(join(mediaRoot, account, folder, name), data);
  }

  async function restartWith(accounts: string[]): Promise<void> {
    await stopDriveEngine();
    clearDriveSingletons();
    await saveDriveSettings({ enabled: true, accounts });
  }

  it("keeps going when one file is refused, and says how many failed", async () => {
    await addFile("acct_a", "Image", "100_1.png", samplePng);
    await addFile("acct_b", "Image", "200_1.png", samplePng);
    await addFile("acct_a", "Image", "101_1.png", samplePng);
    fakeDrive.rejectNames.add("101_1.png");
    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: ["acct_a", "acct_b"] });

    const partial = await getDriveEngine().syncNow();
    expect(partial.state).toBe("error");
    expect(partial.error).toContain("1 file couldn't be uploaded");
    expect(partial.accounts.find((a) => a.account === "acct_a")).toMatchObject({ state: "error", pendingUploads: 1 });
    expect(fakeDrive.uploadCount).toBe(2);

    fakeDrive.rejectNames.clear();
    const complete = await getDriveEngine().syncNow();
    expect(complete.state).toBe("idle");
    expect(complete.error).toBeNull();
    expect(fakeDrive.uploadCount).toBe(3);
  });

  it("stops at the first refusal when Drive is full", async () => {
    await addFile("acct_a", "Image", "100_1.png", samplePng);
    await addFile("acct_a", "Image", "101_1.png", samplePng);
    fakeDrive.storageFull = true;
    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: ["acct_a"] });

    const status = await getDriveEngine().syncNow();
    expect(status.state).toBe("error");
    expect(status.error).toContain("Google Drive is full");
    expect(status.retryAt).not.toBeNull();
    expect(uploadsStarted()).toBe(1);
  });

  it("continues an interrupted upload after a restart instead of starting again", async () => {
    const video = randomBytes(9 * 1024 * 1024);
    await addFile("acct_a", "Video", "300_1.mp4", video);
    fakeDrive.failChunkAt = 4 * 1024 * 1024;
    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: ["acct_a"] });
    expect((await getDriveEngine().syncNow()).state).toBe("error");

    await restartWith(["acct_a"]);
    fakeDrive.requests = [];
    expect((await getDriveEngine().syncNow()).state).toBe("idle");

    expect(uploadsStarted()).toBe(0);
    expect(fakeDrive.requests.filter((r) => r.method === "PUT")).toHaveLength(3);
    const uploaded = [...fakeDrive.nodes.values()].find((n) => n.name === "300_1.mp4");
    expect(uploaded?.data.equals(video)).toBe(true);
    expect(JSON.parse(await readFile(join(homeDir, "drive-uploads.json"), "utf8"))).toEqual({});
  });

  it("starts an upload over when Google no longer has its session", async () => {
    const video = randomBytes(5 * 1024 * 1024);
    await addFile("acct_a", "Video", "400_1.mp4", video);
    fakeDrive.failChunkAt = 4 * 1024 * 1024;
    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: ["acct_a"] });
    await getDriveEngine().syncNow();

    fakeDrive.sessions.clear();
    fakeDrive.requests = [];
    expect((await getDriveEngine().syncNow()).state).toBe("idle");

    expect(uploadsStarted()).toBe(1);
    const uploaded = [...fakeDrive.nodes.values()].find((n) => n.name === "400_1.mp4");
    expect(uploaded?.data.equals(video)).toBe(true);
  });

  it("handles rate limits, expired sign-in, and offline state cleanly", async () => {
    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: [] });

    // Rate limit (429 Retry-After)
    fakeDrive.forceMode = "rate_limit";
    const rateLimited = await getDriveEngine().syncNow();
    expect(rateLimited.state).toBe("rate_limited");
    expect(rateLimited.retryAt).not.toBeNull();

    // Expired token (401 + invalid_grant on refresh)
    fakeDrive.forceMode = "expired";
    const expired = await getDriveEngine().syncNow();
    expect(expired.state).toBe("expired");
    expect(expired.auth.expired).toBe(true);

    // Re-sign in and test offline (unreachable loopback port)
    fakeDrive.forceMode = "normal";
    await signInViaLoopback(fakeDrive);
    process.env.GATHER_DRIVE_API_BASE = "http://127.0.0.1:1";
    const offline = await getDriveEngine().syncNow();
    expect(offline.state).toBe("offline");
  });

  it("streams open-ended Range (bytes=0-) and non-range large Drive videos one chunk at a time without buffering the whole file", async () => {
    await signInViaLoopback(fakeDrive);

    const rootFolder = fakeDrive.seedNode({
      name: "grabberX",
      mimeType: "application/vnd.google-apps.folder",
      parents: ["root"],
      data: Buffer.alloc(0),
    });
    const acctFolder = fakeDrive.seedNode({
      name: "stream_artist",
      mimeType: "application/vnd.google-apps.folder",
      parents: [rootFolder.id],
      data: Buffer.alloc(0),
    });
    const videoFolder = fakeDrive.seedNode({
      name: "Video",
      mimeType: "application/vnd.google-apps.folder",
      parents: [acctFolder.id],
      data: Buffer.alloc(0),
    });

    // 6 MB video = 3 x 2 MB chunks.
    const videoSize = 6 * 1024 * 1024;
    const videoPayload = Buffer.alloc(videoSize);
    for (let i = 0; i < videoSize; i += 4096) videoPayload.writeUInt32BE(i, i);
    fakeDrive.seedNode({
      name: "700_1.mp4",
      mimeType: "video/mp4",
      parents: [videoFolder.id],
      data: videoPayload,
      appProperties: { gatherPath: "Video/700_1.mp4" },
    });

    await saveDriveSettings({ enabled: true, accounts: [] });
    await getDriveEngine().syncNow();

    // 1. Open-ended `Range: bytes=0-` (what browsers send on <video> load): must fetch ONLY chunk 0
    // before streaming begins, and cancelling early must NOT download chunks 1 or 2.
    fakeDrive.mediaDownloadCount = 0;
    const rangeRes = await mediaGet(
      new Request("http://127.0.0.1/api/media?account=stream_artist&path=Video/700_1.mp4", {
        headers: { range: "bytes=0-" },
      }),
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-${videoSize - 1}/${videoSize}`);
    expect(rangeRes.headers.get("content-length")).toBe(String(videoSize));
    expect(fakeDrive.mediaDownloadCount).toBe(1);

    const reader1 = rangeRes.body!.getReader();
    const firstPiece = await reader1.read();
    expect(firstPiece.done).toBe(false);
    expect(firstPiece.value!.length).toBeGreaterThan(0);
    expect(Buffer.from(firstPiece.value!)).toEqual(videoPayload.subarray(0, firstPiece.value!.length));
    await reader1.cancel();
    expect(fakeDrive.mediaDownloadCount).toBe(1);

    // 2. Non-range GET on a large video must also stream chunk-by-chunk instead of downloading the whole file first.
    await clearDriveCache();
    fakeDrive.mediaDownloadCount = 0;
    const fullResEarly = await mediaGet(new Request("http://127.0.0.1/api/media?account=stream_artist&path=Video/700_1.mp4"));
    expect(fullResEarly.status).toBe(200);
    expect(fullResEarly.headers.get("content-length")).toBe(String(videoSize));
    expect(fakeDrive.mediaDownloadCount).toBe(1);
    const reader2 = fullResEarly.body!.getReader();
    const firstFullPiece = await reader2.read();
    expect(firstFullPiece.done).toBe(false);
    expect(Buffer.from(firstFullPiece.value!)).toEqual(videoPayload.subarray(0, firstFullPiece.value!.length));
    await reader2.cancel();
    expect(fakeDrive.mediaDownloadCount).toBe(1);

    // 3. Reading the full stream to completion delivers all 6 MB identically across all 3 chunks.
    const fullRes = await mediaGet(new Request("http://127.0.0.1/api/media?account=stream_artist&path=Video/700_1.mp4"));
    expect(fullRes.status).toBe(200);
    expect(Buffer.from(await fullRes.arrayBuffer())).toEqual(videoPayload);
    // Chunk 0 was already cached; chunks 1 and 2 were fetched lazily on demand.
    expect(fakeDrive.mediaDownloadCount).toBe(3);
  });

  it("keeps files deleted via desktop or phone hidden from the gallery while externally removed files still show, and never deletes on Drive", async () => {
    await mkdir(join(mediaRoot, "acct_del", "Image"), { recursive: true });
    await writeFile(join(mediaRoot, "acct_del", "archive.sqlite3"), "sqlite");
    await writeFile(join(mediaRoot, "acct_del", "Image", "100_1.png"), samplePng);
    await writeFile(join(mediaRoot, "acct_del", "Image", "100_2.png"), samplePng);
    await writeFile(join(mediaRoot, "acct_del", "Image", "100_3.png"), samplePng);

    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: ["acct_del"] });
    await getDriveEngine().syncNow();
    expect(fakeDrive.uploadCount).toBe(3);

    // 1. Delete via desktop action.
    const desktopDel = await deleteFile("acct_del", "Image/100_1.png", false);
    expect(desktopDel).toEqual({ ok: true });

    // 2. Delete via phone recycle command (directed to temp recycle dir).
    const recycleDir = join(homeDir, "recycle");
    const prevRecycle = process.env.GATHER_TEST_RECYCLE_DIR;
    process.env.GATHER_TEST_RECYCLE_DIR = recycleDir;
    try {
      const phoneDel = await recycleAccountFiles("acct_del", ["Image/100_2.png"]);
      expect(phoneDel.deleted).toEqual(["Image/100_2.png"]);
      expect(phoneDel.failed).toEqual([]);
    } finally {
      if (prevRecycle === undefined) delete process.env.GATHER_TEST_RECYCLE_DIR;
      else process.env.GATHER_TEST_RECYCLE_DIR = prevRecycle;
    }

    // 3. Remove third file outside the app (e.g. freed local space / new PC).
    await rm(join(mediaRoot, "acct_del", "Image", "100_3.png"));

    // Deleted files stay gone; externally removed file still appears as Drive-only.
    const itemsBeforeSync = await listAccountMedia("acct_del", false);
    expect(itemsBeforeSync.map((i) => ({ path: i.path, remote: i.remote }))).toEqual([
      { path: "Image/100_3.png", remote: true },
    ]);

    // Survives another Drive sync pass and /api/media refuses the deleted files.
    await getDriveEngine().syncNow();
    const itemsAfterSync = await listAccountMedia("acct_del", false);
    expect(itemsAfterSync.map((i) => ({ path: i.path, remote: i.remote }))).toEqual([
      { path: "Image/100_3.png", remote: true },
    ]);
    expect((await mediaGet(new Request("http://127.0.0.1/api/media?account=acct_del&path=Image/100_1.png"))).status).toBe(404);
    expect((await mediaGet(new Request("http://127.0.0.1/api/media?account=acct_del&path=Image/100_2.png"))).status).toBe(404);
    expect((await mediaGet(new Request("http://127.0.0.1/api/media?account=acct_del&path=Image/100_3.png"))).status).toBe(200);
    expect(fakeDrive.deleteCount).toBe(0);
  });

  it("renames a synced account without duplicating it, keeps syncing under the new name, and renames the Drive folder without re-uploading", async () => {
    await mkdir(join(mediaRoot, "acct_old", "Image"), { recursive: true });
    await writeFile(join(mediaRoot, "acct_old", "archive.sqlite3"), "sqlite");
    await writeFile(join(mediaRoot, "acct_old", "Image", "100_1.png"), samplePng);

    await signInViaLoopback(fakeDrive);
    await saveDriveSettings({ enabled: true, accounts: ["acct_old"] });
    await getDriveEngine().syncNow();
    expect(fakeDrive.uploadCount).toBe(1);

    await moveAccountFolder("acct_old", "acct_new");

    // Immediately after rename: no duplicate old account, settings and catalog moved to new name.
    const accountsImmediate = await listAccounts();
    expect(accountsImmediate.map((a) => a.folder)).toEqual(["acct_new"]);
    expect((await getDriveSettings()).accounts).toEqual(["acct_new"]);
    expect((await listDriveAccounts()).map((a) => a.account)).toEqual(["acct_new"]);

    // Syncing applies the remote folder rename without re-uploading or recreating acct_old.
    await getDriveEngine().syncNow();
    expect(fakeDrive.uploadCount).toBe(1);
    expect(fakeDrive.deleteCount).toBe(0);
    expect((await listAccounts()).map((a) => a.folder)).toEqual(["acct_new"]);
    expect((await listDriveAccounts()).map((a) => a.account)).toEqual(["acct_new"]);

    // New files under the renamed folder continue syncing to Drive.
    await writeFile(join(mediaRoot, "acct_new", "Image", "101_1.png"), samplePng);
    await getDriveEngine().syncNow();
    expect(fakeDrive.uploadCount).toBe(2);
    expect((await listDriveAccountFiles("acct_new")).map((f) => f.path).sort()).toEqual([
      "Image/100_1.png",
      "Image/101_1.png",
    ]);
  });

  it("skips Drive-only accounts in scheduler, update commands, update check, and offline index", async () => {
    await signInViaLoopback(fakeDrive);

    const rootFolder = fakeDrive.seedNode({
      name: "grabberX",
      mimeType: "application/vnd.google-apps.folder",
      parents: ["root"],
      data: Buffer.alloc(0),
    });
    const remoteAcctFolder = fakeDrive.seedNode({
      name: "cloud_only",
      mimeType: "application/vnd.google-apps.folder",
      parents: [rootFolder.id],
      data: Buffer.alloc(0),
    });
    const imageFolder = fakeDrive.seedNode({
      name: "Image",
      mimeType: "application/vnd.google-apps.folder",
      parents: [remoteAcctFolder.id],
      data: Buffer.alloc(0),
    });
    fakeDrive.seedNode({
      name: "900_1.png",
      mimeType: "image/png",
      parents: [imageFolder.id],
      data: samplePng,
      appProperties: { gatherPath: "Image/900_1.png" },
    });

    await saveDriveSettings({ enabled: true, accounts: [] });
    await getDriveEngine().syncNow();

    // listAccounts() marks Drive-only accounts with `remote: true`.
    const accounts = await listAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts[0]!.folder).toBe("cloud_only");
    expect(accounts[0]!.remote).toBe(true);

    // 1. Single update refuses Drive-only account; Update all skips it without enqueueing.
    const single = await updateAccountFolder("cloud_only");
    expect(single.ok).toBe(false);
    const all = await updateAccountFolders(undefined);
    expect(all).toEqual({ ok: true, data: { started: 0, skipped: [], assumed: [] } });

    // 2. Scheduler enqueues local accounts, never Drive-only accounts.
    await mkdir(join(mediaRoot, "local_acct", "Image"), { recursive: true });
    await writeFile(join(mediaRoot, "local_acct", "archive.sqlite3"), "sqlite");
    const enqueued: string[] = [];
    const baseSettings = await getSettings();
    let passDone!: () => void;
    const waitPass = new Promise<void>((resolve) => {
      passDone = resolve;
    });
    const scheduler = new Scheduler({
      getSettings: async () => ({
        ...baseSettings,
        schedule: { enabled: true, frequency: { kind: "daily", time: "09:00" } },
      }),
      getState: async () => ({ nextDueAt: new Date(Date.now() - 1000).toISOString(), frequency: "daily:09:00" }),
      saveState: async () => {},
      listAccounts,
      listRuns: async () => [],
      activeRuns: () => [],
      findActive: () => undefined,
      enqueue: async (spec) => {
        enqueued.push(spec.account);
        return {
          id: `run-${spec.account}`,
          spec,
          steps: [],
          status: "done",
          stepIndex: 0,
          counts: { saved: 0, skipped: 0, failed: 0 },
        };
      },
      waitFor: async () => {
        passDone();
        return undefined;
      },
      notify: () => {},
      now: () => new Date(),
    });
    scheduler.start();
    await waitPass;
    scheduler.stop();
    expect(enqueued).toEqual(["local_acct"]);

    // 3. UpdateChecker checks local accounts only (never spawns gallery-dl for Drive-only).
    const checkedArgs: string[][] = [];
    const checker = new UpdateChecker({
      startProcess: ({ argv }) => {
        checkedArgs.push(argv);
        return {
          pid: 1,
          stop: async () => {},
          done: Promise.resolve({ exitCode: 0, stopped: false }),
        };
      },
      listAccounts,
      listRuns: async () => [],
      getSettings,
      isActive: () => false,
      pauseAccount: async () => {},
    });
    checker.start();
    await checker.idle();
    expect(checkedArgs.length).toBeGreaterThan(0);
    expect(checkedArgs.every((argv) => !argv.some((arg) => arg.includes("cloud_only")))).toBe(true);

    // 4. Offline index includes local accounts only, excluding Drive-only accounts.
    const offlineSnap = await getOfflineIndexSnapshot({ ...DEFAULT_OFFLINE_SETTINGS, enabled: true });
    expect(offlineSnap.accounts.map((a) => a.folder)).toEqual(["local_acct"]);
  });
});
