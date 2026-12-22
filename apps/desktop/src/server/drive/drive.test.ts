import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteFile } from "@/app/library/[account]/actions";
import { driveSyncView, isDriveSyncableFile } from "@grabberx/shared/lib/drive";
import { getDriveAuthPublic, getValidDriveAccessToken, signOutDrive } from "@/server/drive/auth";
import { clearDriveCache, getDriveCacheBytes, pruneDriveCache } from "@/server/drive/cache";
import { getDriveCatalogVersion, listDriveAccountFiles, listDriveAccounts } from "@/server/drive/catalog";
import { uploadDriveFile } from "@/server/drive/client";
import { applyDriveSettings, phoneDriveView } from "@/server/drive/commands";
import { getDriveEngine, startDriveEngineIfEnabled, stopDriveEngine } from "@/server/drive/engine";
import { driveKeepProgress, keepDriveAccountsNow } from "@/server/drive/keep";
import { getDriveSettings, saveDriveEncryption, saveDriveSettings } from "@/server/drive/settings";
import { recycleAccountFiles } from "@/server/file-commands";
import { listAccountMedia } from "@/server/gallery-media";
import { listAccounts, moveAccountFolder } from "@/server/library";
import { updateAccountFolder, updateAccountFolders } from "@/server/library-commands";
import { getOfflineIndexSnapshot } from "@/server/offline/index";
import { settleFolderSources } from "@/server/folder-site";
import { Scheduler } from "@/server/scheduler";
import { getSettings } from "@/server/store";
import { UpdateChecker } from "@/server/update-check";
import {
  bytesOf,
  clearDriveSingletons,
  connect,
  media,
  signInViaLoopback,
  sync,
  uploadsStarted,
  driveSandbox,
} from "@/test/fake-drive";
import { deferred, listen, put, putArchive, until } from "@/test/kit";

const MB = 1024 * 1024;
const box = driveSandbox();
let png: Buffer;

beforeAll(async () => {
  png = await sharp({ create: { width: 32, height: 24, channels: 4, background: { r: 60, g: 120, b: 220, alpha: 1 } } })
    .png()
    .toBuffer();
});

// Plain uploads are what Drive already holds from before; encrypted.test.ts covers the encrypted ones.
beforeEach(() => saveDriveEncryption(false).then(() => {}));

const local = (path: string, data: Buffer | string = png) => put(box.media, path, data);
const uploaded = (name: string) => [...box.drive.nodes.values()].find((node) => node.name === name);
const restartWith = async (accounts: string[]) => {
  await stopDriveEngine();
  clearDriveSingletons();
  await saveDriveSettings({ enabled: true, accounts });
};
const driveAccounts = async () => (await listDriveAccounts()).map((a) => a.account);
const folders = async () => (await listAccounts()).map((a) => a.folder);
const drivePaths = async (account: string) => (await listDriveAccountFiles(account)).map((f) => f.path).sort();

/** A video whose bytes say where they are, so any sought range can be checked. */
function markedVideo(size: number): Buffer {
  const video = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4096) video.writeUInt32BE(i, i);
  return video;
}

describe("Google Drive sync (experimental)", () => {
  it("is off by default and makes zero network requests while disabled", async () => {
    expect(await getDriveSettings()).toMatchObject({ enabled: false, accounts: [] });
    await startDriveEngineIfEnabled();
    await listAccounts();
    expect((await media("remote_only", "Image/1.png")).status).toBe(404);
    expect(box.drive.requests).toHaveLength(0);
  });

  it("refuses archive.sqlite3, journals, .part files, and non-media files everywhere", async () => {
    for (const name of ["archive.sqlite3", "ARCHIVE.SQLITE3", "archive.sqlite3-wal", "archive.sqlite3-shm", "12345_1.jpg.part",
      ".hidden.jpg", "metadata.json"]) {
      expect(isDriveSyncableFile(name), name).toBe(false);
    }
    expect([isDriveSyncableFile("12345_1.jpg"), isDriveSyncableFile("12345_1.mp4")]).toEqual([true, true]);
    await expect(
      uploadDriveFile({
        filePath: await local("archive.sqlite3", "sqlite-header"),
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
    await signInViaLoopback(box.drive);
    const pub = await getDriveAuthPublic();
    const signedIn = { connected: true, email: "owner@example.com", hasClientId: true, hasClientSecret: true, signingIn: false };
    expect(pub).toMatchObject(signedIn);
    // Tokens/secrets are never exposed in public auth summary.
    expect(JSON.stringify(pub)).not.toMatch(/access-token-1|refresh-token-1|test-secret/);
    expect(await readFile(join(box.home, "drive-auth.json"), "utf8")).toContain("refresh-token-1");
  });

  it("uploads only selected accounts, skips archive.sqlite3 and already-uploaded files, resumes after restart, and never deletes", async () => {
    const archive = "SQLite format 3\0important-archive-data";
    await local("acct_sync/archive.sqlite3", archive);
    await local("acct_sync/Image/100_1.png");
    await local("acct_sync/Image/100_2.jpg.part", "partial");
    await local("acct_skip/Image/200_1.png");
    await connect(box.drive, ["acct_sync"]);

    expect((await sync()).state).toBe("idle");
    expect([box.drive.uploadCount, box.drive.deleteCount]).toEqual([1, 0]);
    const names = [...box.drive.nodes.values()].map((n) => n.name);
    expect(names).toContain("100_1.png");
    for (const name of ["archive.sqlite3", "100_2.jpg.part", "200_1.png"]) expect(names).not.toContain(name);
    expect(await readFile(join(box.media, "acct_sync", "archive.sqlite3"), "utf8")).toBe(archive);

    // Second sync pass skips what is already uploaded.
    await sync();
    expect(box.drive.uploadCount).toBe(1);

    // Simulate process restart: wipe in-memory singletons, add one new file, sync again.
    await restartWith(["acct_sync"]);
    await local("acct_sync/Image/101_1.png");
    expect((await sync()).state).toBe("idle");
    expect([box.drive.uploadCount, box.drive.deleteCount]).toEqual([2, 0]);
    expect(await drivePaths("acct_sync")).toEqual(["Image/100_1.png", "Image/101_1.png"]);
  });

  it("shows Drive-only accounts and files seamlessly with thumbnails, full viewing, chunk-cached video Range seeking, and cache clearing", async () => {
    await signInViaLoopback(box.drive);
    // A remote-only account with a photo and a 5 MB video (spans 3 x 2 MB cache chunks).
    const size = 5 * MB;
    const video = markedVideo(size);
    const photo = box.drive.seed("grabberX/cloud_artist/Image/500_1.png", png, {
      gatherPath: "Image/500_1.png",
      gatherWidth: "32",
      gatherHeight: "24",
    });
    photo.thumbnailLink = `${box.drive.baseUrl}/thumb/${photo.id}`;
    const props = { gatherPath: "Video/501_1.mp4", gatherWidth: "1280", gatherHeight: "720", gatherDuration: "12.5" };
    box.drive.seed("grabberX/cloud_artist/Video/501_1.mp4", video, props);
    await saveDriveSettings({ enabled: true, accounts: [] });
    await sync();

    // The account is in the Library with no local folder, its items marked remote.
    expect(await folders()).toContain("cloud_artist");
    const items = await listAccountMedia("cloud_artist", true);
    expect(items.map((item) => item.remote)).toEqual([true, true]);

    // Thumbnail and full photo are cached on disk after the first request.
    const thumb = () => media("cloud_artist", "Image/500_1.png", { thumb: 480 });
    const first = await thumb();
    expect([first.status, first.headers.get("content-type")]).toEqual([200, "image/webp"]);
    const requests = box.drive.requests.length;
    expect((await thumb()).status).toBe(200);
    expect(box.drive.requests.length).toBe(requests);
    const full = await media("cloud_artist", "Image/500_1.png");
    expect(full.status).toBe(200);
    expect(await bytesOf(full)).toEqual(png);
    let downloads = box.drive.mediaDownloadCount;
    expect((await media("cloud_artist", "Image/500_1.png")).status).toBe(200);
    expect(box.drive.mediaDownloadCount).toBe(downloads);

    // Video seeking by HTTP Range: the start, then past the 2 MB boundary.
    const read = async (start: number) => {
      const res = await media("cloud_artist", "Video/501_1.mp4", { range: `bytes=${start}-${start + 4095}` });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(`bytes ${start}-${start + 4095}/${size}`);
      expect(await bytesOf(res)).toEqual(video.subarray(start, start + 4096));
    };
    await read(0);
    await read(2_500_000);
    // Seeking again inside the same 2 MB chunk hits the local chunk cache with no new Drive request.
    downloads = box.drive.mediaDownloadCount;
    await read(2_500_000 + 8192);
    expect(box.drive.mediaDownloadCount).toBe(downloads);

    // The local cache clears cleanly without touching Drive.
    expect(await getDriveCacheBytes()).toBeGreaterThan(0);
    await clearDriveCache();
    expect(await getDriveCacheBytes()).toBe(0);
    expect(box.drive.deleteCount).toBe(0);
  });

  it("keeps a Drive-only account whole on this PC, outside the cache limit", async () => {
    await signInViaLoopback(box.drive);
    const photo = Buffer.alloc(300 * 1024, 7);
    box.drive.seed("grabberX/kept_artist/Image/600_1.png", photo, { gatherPath: "Image/600_1.png" });
    box.drive.seed("grabberX/kept_artist/Image/601_1.png", photo, { gatherPath: "Image/601_1.png" });
    await saveDriveSettings({ enabled: true, accounts: [] });
    await sync();

    await applyDriveSettings({ keepOnPc: ["kept_artist"] });
    await keepDriveAccountsNow();
    expect(driveKeepProgress()).toMatchObject({ total: 2, done: 2, failed: 0 });
    // Kept files are never pruned, even past a limit that can't hold them, nor cleared.
    await pruneDriveCache(0);
    await clearDriveCache();
    const downloads = box.drive.mediaDownloadCount;
    expect(await bytesOf(await media("kept_artist", "Image/600_1.png"))).toEqual(photo);
    expect(box.drive.mediaDownloadCount).toBe(downloads);
  });

  it("stops asking for kept files once Google says there were too many requests, and fetches them later", async () => {
    await signInViaLoopback(box.drive);
    for (let n = 0; n < 60; n += 1) box.drive.seed(`grabberX/kept_artist/Image/${600 + n}_1.png`, png, { gatherPath: `Image/${600 + n}_1.png` });
    await saveDriveSettings({ enabled: true, accounts: [] });
    await sync();
    await saveDriveSettings({ keepOnPc: ["kept_artist"] });
    box.drive.limitDownloads = true;
    box.drive.delayMs = 5;
    await keepDriveAccountsNow();
    expect(box.drive.mediaDownloadCount).toBeLessThanOrEqual(8);
    expect(driveKeepProgress()).toMatchObject({ total: 60, done: 0, running: false });

    box.drive.limitDownloads = false;
    await keepDriveAccountsNow();
    expect(driveKeepProgress()).toMatchObject({ total: 60, done: 60, failed: 0 });
  });

  it("keeps going when one file is refused, and says how many failed", async () => {
    for (const path of ["acct_a/Image/100_1.png", "acct_b/Image/200_1.png", "acct_a/Image/101_1.png"]) await local(path);
    box.drive.rejectNames.add("101_1.png");
    await connect(box.drive, ["acct_a", "acct_b"]);
    const partial = await sync();
    expect(partial.state).toBe("error");
    expect(partial.error).toContain("1 file couldn't be uploaded");
    expect(partial.accounts.find((a) => a.account === "acct_a")).toMatchObject({ state: "error", pendingUploads: 1 });
    expect(box.drive.uploadCount).toBe(2);

    box.drive.rejectNames.clear();
    expect(await sync()).toMatchObject({ state: "idle", error: null });
    expect(box.drive.uploadCount).toBe(3);
  });

  it("stops at the first refusal when Drive is full", async () => {
    for (let n = 0; n < 12; n += 1) await local(`acct_a/Image/${100 + n}_1.png`);
    box.drive.storageFull = true;
    await connect(box.drive, ["acct_a"]);
    await saveDriveSettings({ uploadConcurrency: 3 });
    const status = await sync();
    expect(status.state).toBe("error");
    expect(status.error).toContain("Google Drive is full");
    expect(status.retryAt).not.toBeNull();
    // The ones that were already on their way, and no others.
    expect(uploadsStarted(box.drive, "multipart")).toBeLessThanOrEqual(3);
  });

  async function interrupted(path: string, size: number) {
    const video = randomBytes(size);
    await local(path, video);
    box.drive.failChunkAt = 8 * MB;
    await connect(box.drive, ["acct_a"]);
    expect((await sync()).state).toBe("error");
    box.drive.requests = [];
    return video;
  }

  it("continues an interrupted upload after a restart instead of starting again", async () => {
    const video = await interrupted("acct_a/Video/300_1.mp4", 17 * MB);
    await restartWith(["acct_a"]);
    expect((await sync()).state).toBe("idle");
    expect(uploadsStarted(box.drive)).toBe(0);
    expect(box.drive.requests.filter((r) => r.method === "PUT")).toHaveLength(3);
    expect(uploaded("300_1.mp4")?.data.equals(video)).toBe(true);
    expect(JSON.parse(await readFile(join(box.home, "drive-uploads.json"), "utf8"))).toEqual({});
  });

  it("starts an upload over when Google no longer has its session", async () => {
    const video = await interrupted("acct_a/Video/400_1.mp4", 9 * MB);
    box.drive.sessions.clear();
    expect((await sync()).state).toBe("idle");
    expect(uploadsStarted(box.drive)).toBe(1);
    expect(uploaded("400_1.mp4")?.data.equals(video)).toBe(true);
  });

  it("handles rate limits, expired sign-in, and offline state cleanly", async () => {
    await connect(box.drive);
    box.drive.forceMode = "rate_limit";
    const limited = await sync();
    expect(limited.state).toBe("rate_limited");
    expect(limited.retryAt).not.toBeNull();
    // Expired token (401 + invalid_grant on refresh)
    box.drive.forceMode = "expired";
    expect(await sync()).toMatchObject({ state: "expired", auth: { expired: true } });
    box.drive.forceMode = "normal";
    await signInViaLoopback(box.drive);
    process.env.GATHER_DRIVE_API_BASE = "http://127.0.0.1:1";
    expect((await sync()).state).toBe("offline");
  });

  it("streams open-ended Range (bytes=0-) and non-range large Drive videos one chunk at a time without buffering the whole file", async () => {
    await signInViaLoopback(box.drive);
    const size = 6 * MB;
    const video = markedVideo(size);
    box.drive.seed("grabberX/stream_artist/Video/700_1.mp4", video, { gatherPath: "Video/700_1.mp4" });
    await saveDriveSettings({ enabled: true, accounts: [] });
    await sync();
    const get = (range?: string) => media("stream_artist", "Video/700_1.mp4", { range });
    /** Reads the first piece and hangs up: only chunk 0 may have been fetched. */
    const peek = async (res: Response) => {
      expect(res.headers.get("content-length")).toBe(String(size));
      expect(box.drive.mediaDownloadCount).toBe(1);
      const reader = res.body!.getReader();
      const piece = await reader.read();
      expect(piece.done).toBe(false);
      expect(piece.value!.length).toBeGreaterThan(0);
      expect(Buffer.from(piece.value!)).toEqual(video.subarray(0, piece.value!.length));
      await reader.cancel();
      expect(box.drive.mediaDownloadCount).toBe(1);
    };

    // What browsers send on <video> load.
    box.drive.mediaDownloadCount = 0;
    const ranged = await get("bytes=0-");
    expect([ranged.status, ranged.headers.get("content-range")]).toEqual([206, `bytes 0-${size - 1}/${size}`]);
    await peek(ranged);
    // A non-range GET on a large video streams chunk by chunk too.
    await clearDriveCache();
    box.drive.mediaDownloadCount = 0;
    const whole = await get();
    expect(whole.status).toBe(200);
    await peek(whole);
    // Read to the end: chunk 0 was cached, chunks 1 and 2 are fetched on demand.
    const complete = await get();
    expect(complete.status).toBe(200);
    expect(await bytesOf(complete)).toEqual(video);
    expect(box.drive.mediaDownloadCount).toBe(3);
  });

  it("keeps files deleted via desktop or phone hidden from the gallery while externally removed files still show, and never deletes on Drive", async () => {
    await local("acct_del/archive.sqlite3", "sqlite");
    for (const n of [1, 2, 3]) await local(`acct_del/Image/100_${n}.png`);
    await connect(box.drive, ["acct_del"]);
    await sync();
    expect(box.drive.uploadCount).toBe(3);

    // Delete one on the desktop, one as a phone does (into a temporary recycle folder), one outside the app.
    expect(await deleteFile("acct_del", "Image/100_1.png", false)).toEqual({ ok: true });
    const previous = process.env.GATHER_TEST_RECYCLE_DIR;
    process.env.GATHER_TEST_RECYCLE_DIR = join(box.home, "recycle");
    try {
      const phone = await recycleAccountFiles("acct_del", ["Image/100_2.png"]);
      expect(phone).toEqual({ deleted: ["Image/100_2.png"], failed: [] });
    } finally {
      if (previous === undefined) delete process.env.GATHER_TEST_RECYCLE_DIR;
      else process.env.GATHER_TEST_RECYCLE_DIR = previous;
    }
    await rm(join(box.media, "acct_del", "Image", "100_3.png"));

    // Deleted files stay gone; the externally removed file still appears as Drive-only, also after another pass.
    const shown = async () => (await listAccountMedia("acct_del", false)).map((i) => [i.path, i.remote]);
    expect(await shown()).toEqual([["Image/100_3.png", true]]);
    await sync();
    expect(await shown()).toEqual([["Image/100_3.png", true]]);
    for (const [n, status] of [[1, 404], [2, 404], [3, 200]]) {
      expect((await media("acct_del", `Image/100_${n}.png`)).status).toBe(status);
    }
    expect(box.drive.deleteCount).toBe(0);
  });

  it("renames a synced account without duplicating it, keeps syncing under the new name, and renames the Drive folder without re-uploading", async () => {
    await local("acct_old/archive.sqlite3", "sqlite");
    await local("acct_old/Image/100_1.png");
    await connect(box.drive, ["acct_old"]);
    await sync();
    expect(box.drive.uploadCount).toBe(1);

    await moveAccountFolder("acct_old", "acct_new");
    // No duplicate old account at once: settings and catalog moved to the new name.
    expect(await folders()).toEqual(["acct_new"]);
    expect((await getDriveSettings()).accounts).toEqual(["acct_new"]);
    expect(await driveAccounts()).toEqual(["acct_new"]);

    // Syncing renames the remote folder without re-uploading or recreating acct_old.
    await sync();
    expect([box.drive.uploadCount, box.drive.deleteCount]).toEqual([1, 0]);
    expect([await folders(), await driveAccounts()]).toEqual([["acct_new"], ["acct_new"]]);
    await local("acct_new/Image/101_1.png");
    await sync();
    expect(box.drive.uploadCount).toBe(2);
    expect(await drivePaths("acct_new")).toEqual(["Image/100_1.png", "Image/101_1.png"]);
  });

  it("skips Drive-only accounts in scheduler, update commands, update check, and offline index", async () => {
    await signInViaLoopback(box.drive);
    box.drive.seed("grabberX/cloud_only/Image/900_1.png", png, { gatherPath: "Image/900_1.png" });
    await saveDriveSettings({ enabled: true, accounts: [] });
    await sync();
    expect(await listAccounts()).toEqual([expect.objectContaining({ folder: "cloud_only", remote: true })]);

    // Single update refuses a Drive-only account; Update all skips it without enqueueing.
    expect((await updateAccountFolder("cloud_only")).ok).toBe(false);
    expect(await updateAccountFolders(undefined)).toEqual({ ok: true, data: { started: 0, skipped: [], assumed: [] } });

    // The scheduler enqueues local accounts, never Drive-only ones.
    await local("local_acct/Image/1.png");
    await putArchive((await getSettings()).mediaRoot, "local_acct", ["twitter1800000000000000001_1"]);
    const enqueued: string[] = [];
    const passed = deferred();
    const base = await getSettings();
    const scheduler = new Scheduler({
      getSettings: async () => ({ ...base, schedule: { enabled: true, frequency: { kind: "daily", time: "09:00" } } }),
      getState: async () => ({ nextDueAt: new Date(Date.now() - 1000).toISOString(), frequency: "daily:09:00" }),
      saveState: async () => {},
      listAccounts,
      listRuns: async () => [],
      sourcesOf: settleFolderSources,
      activeRuns: () => [],
      findActive: () => undefined,
      enqueue: async (spec) => {
        enqueued.push(spec.account);
        const counts = { saved: 0, skipped: 0, failed: 0 };
        return { id: `run-${spec.account}`, spec, steps: [], status: "done", stepIndex: 0, counts };
      },
      waitFor: async () => {
        passed.resolve();
        return undefined;
      },
      notify: () => {},
      now: () => new Date(),
    });
    scheduler.start();
    await passed.promise;
    scheduler.stop();
    expect(enqueued).toEqual(["local_acct"]);

    // The update check never spawns gallery-dl for a Drive-only account.
    const checked: string[][] = [];
    const checker = new UpdateChecker({
      startProcess: ({ argv }) => {
        checked.push(argv);
        return { pid: 1, stop: async () => {}, done: Promise.resolve({ exitCode: 0, stopped: false }) };
      },
      listAccounts,
      listRuns: async () => [],
      getSettings,
      isActive: () => false,
      pauseAccount: async () => {},
    });
    checker.start();
    await checker.idle();
    expect(checked.length).toBeGreaterThan(0);
    expect(checked.flat().filter((arg) => arg.includes("cloud_only"))).toEqual([]);

    const offline = await getOfflineIndexSnapshot();
    expect(offline.accounts.map((a) => a.folder)).toEqual(["local_acct"]);
  });
});

describe("uploading several files at once", () => {
  const many = async (count: number, folder = (n: number) => `Image/${2020 + (n % 3)}`) => {
    for (let n = 0; n < count; n += 1) await local(`acct/${folder(n)}/${1000 + n}_1.png`, Buffer.concat([png, Buffer.from(String(n))]));
  };
  const connectWith = async (uploadConcurrency: number) => {
    await connect(box.drive, ["acct"]);
    await saveDriveSettings({ uploadConcurrency });
  };

  it("sends small files in one request each, as many at once as the setting allows, and records every one", async () => {
    await many(24);
    // Long enough for five to overlap while the rest of the suite keeps the PC busy.
    box.drive.delayMs = 60;
    await connectWith(5);
    const status = await sync();
    expect(status).toMatchObject({ state: "idle", working: null });
    expect(status.accounts[0]).toMatchObject({ state: "synced", uploadedFiles: 24, pendingUploads: 0 });
    expect(box.drive.sending.most).toBe(5);
    expect([uploadsStarted(box.drive, "multipart"), uploadsStarted(box.drive)]).toEqual([24, 0]);
    expect(uploaded("1007_1.png")).toMatchObject({ mimeType: "image/png", appProperties: { gatherPath: "Image/2021/1007_1.png" } });
    expect(uploaded("1007_1.png")!.data.equals(Buffer.concat([png, Buffer.from("7")]))).toBe(true);
    // The index on disk holds them all, not only the copy in memory.
    clearDriveSingletons();
    expect(await drivePaths("acct")).toHaveLength(24);
  });

  it("makes each folder once, though several files need it at the same moment", async () => {
    await many(18);
    box.drive.delayMs = 10;
    await connectWith(8);
    await sync();
    const made = [...box.drive.nodes.values()].filter((node) => node.mimeType.endsWith("folder")).map((node) => node.name);
    expect(made.sort()).toEqual(["2020", "2021", "2022", "Image", "acct", "grabberX"]);
  });

  it("uploads one at a time when set to one", async () => {
    await many(5);
    box.drive.delayMs = 5;
    await connectWith(1);
    expect((await sync()).state).toBe("idle");
    expect(box.drive.sending.most).toBe(1);
  });

  it("holds large files to two at a time while small ones go past them", async () => {
    for (const n of [1, 2, 3, 4]) await local(`acct/Video/${n}_1.mp4`, Buffer.alloc(6 * MB, n));
    await many(6, () => "Image");
    box.drive.delayMs = 10;
    await connectWith(6);
    expect((await sync()).state).toBe("idle");
    expect(box.drive.uploadCount).toBe(10);
    expect(box.drive.sending.mostChunks).toBeLessThanOrEqual(2);
    expect([uploadsStarted(box.drive), uploadsStarted(box.drive, "multipart")]).toEqual([4, 6]);
  });

  it("stops them all at a rate limit and sends only the rest next time", async () => {
    await many(20);
    box.drive.delayMs = 5;
    box.drive.limitAfter = 6;
    await connectWith(4);
    const limited = await sync();
    expect(limited.state).toBe("rate_limited");
    expect(limited.accounts[0]!.state).toBe("rate_limited");
    expect(box.drive.uploadCount).toBe(6);
    expect(uploadsStarted(box.drive, "multipart")).toBeLessThanOrEqual(10);
    // Nothing is sent after the pass has ended.
    const requests = box.drive.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(box.drive.requests.length).toBe(requests);

    box.drive.limitAfter = Infinity;
    expect((await sync()).state).toBe("idle");
    expect(box.drive.uploadCount).toBe(20);
    expect(new Set([...box.drive.nodes.values()].map((node) => node.name)).size).toBe(box.drive.nodes.size);
  });

  it("sends as many as it can be set to at once, and every one of them arrives", async () => {
    await many(70);
    box.drive.delayMs = 150;
    await connectWith(32);
    expect((await sync()).state).toBe("idle");
    expect(box.drive.sending.most).toBeGreaterThan(16);
    expect(box.drive.sending.most).toBeLessThanOrEqual(32);
    expect(box.drive.uploadCount).toBe(70);
    clearDriveSingletons();
    expect(await drivePaths("acct")).toHaveLength(70);
  });

  it("goes on with half as many after a rate limit", async () => {
    await many(60, () => "Image");
    box.drive.delayMs = 40;
    box.drive.limitAfter = 5;
    await connectWith(32);
    expect((await sync()).state).toBe("rate_limited");
    box.drive.limitAfter = Infinity;
    box.drive.sending.most = 0;
    expect((await sync()).state).toBe("idle");
    expect(box.drive.sending.most).toBeLessThanOrEqual(16);
    expect(box.drive.sending.most).toBeGreaterThan(4);
    expect(box.drive.uploadCount).toBe(60);
  });

  it("gives up after several failures in a row instead of trying every file", async () => {
    await many(30, () => "Image");
    for (let n = 0; n < 30; n += 1) box.drive.rejectNames.add(`${1000 + n}_1.png`);
    await connectWith(4);
    expect((await sync()).state).toBe("error");
    expect(uploadsStarted(box.drive, "multipart")).toBeLessThanOrEqual(9);
  });

  it("stops promptly when sync is turned off", async () => {
    await many(40);
    box.drive.delayMs = 20;
    await connectWith(4);
    const pass = sync();
    await until(() => box.drive.uploadCount >= 4);
    await stopDriveEngine();
    await pass;
    expect(box.drive.uploadCount).toBeLessThan(20);
  });

  it("renews an access token once for all of them", async () => {
    await many(12, () => "Image");
    box.drive.delayMs = 5;
    await connectWith(6);
    await sync();
    for (let n = 50; n < 62; n += 1) await local(`acct/Image/${n}_1.png`);
    box.drive.validToken = "no longer the one on file";
    box.drive.requests = [];
    expect((await sync()).state).toBe("idle");
    expect(box.drive.requests.filter((request) => request.url === "/token")).toHaveLength(1);
  });

  it("uploads nothing while paused, shows what is on Drive all the same, and goes on when resumed", async () => {
    await many(6);
    box.drive.seed("grabberX/cloud_only/Image/900_1.png", png, { gatherPath: "Image/900_1.png" });
    await connectWith(4);
    await saveDriveSettings({ paused: true });
    const status = await sync();
    expect(box.drive.uploadCount).toBe(0);
    expect(status).toMatchObject({ paused: true, state: "idle", retryAt: null });
    expect(status.accounts.find((a) => a.account === "acct")).toMatchObject({ state: "paused", pendingUploads: 6 });
    expect(driveSyncView(status)).toMatchObject({ headline: "Paused", progress: null, failed: false, counts: { waiting: 6, driveOnly: 1 } });
    expect((await media("cloud_only", "Image/900_1.png")).status).toBe(200);
    expect((await phoneDriveView()).sync?.headline).toBe("Paused");

    await applyDriveSettings({ paused: false });
    await until(() => box.drive.uploadCount === 6);
    await until(async () => (await getDriveEngine().status()).state === "idle");
    expect(driveSyncView(await getDriveEngine().status())).toMatchObject({ headline: "Up to date", counts: { onDrive: 7, waiting: 0 } });
  });

  it("stops a large upload when paused and continues it from there when resumed", async () => {
    const video = randomBytes(33 * MB);
    await local("acct/Video/1_1.mp4", video);
    box.drive.delayMs = 40;
    await connectWith(4);
    const pass = sync();
    const chunks = () => box.drive.requests.filter((request) => request.method === "PUT").length;
    await until(() => chunks() >= 2);
    await applyDriveSettings({ paused: true });
    await pass;
    expect(box.drive.uploadCount).toBe(0);
    const before = chunks();
    await sync();
    expect(chunks()).toBe(before);

    await saveDriveSettings({ paused: false });
    expect((await sync()).state).toBe("idle");
    expect(uploadsStarted(box.drive)).toBe(1);
    expect(uploaded("1_1.mp4")!.data.equals(video)).toBe(true);
  });

  it("says which file, how many more, and how far the account is", async () => {
    await many(12, () => "Image");
    box.drive.delayMs = 25;
    await connectWith(4);
    const pass = sync();
    const views: ReturnType<typeof driveSyncView>[] = [];
    while (box.drive.uploadCount < 12) {
      const status = await getDriveEngine().status();
      if (status.working) views.push(driveSyncView(status));
      await new Promise((resolve) => setTimeout(resolve, 3));
    }
    await pass;
    expect(views.length).toBeGreaterThan(3);
    expect(views.some((view) => / \(\+3 more\)$/.test(view.activity!))).toBe(true);
    // A small file goes up whole, so it never shows a percentage of its own.
    expect(views.every((view) => view.headline === "Syncing acct" && !view.activity!.includes("%"))).toBe(true);
    const done = views.map((view) => view.progress!.done);
    expect(done).toEqual([...done].sort((a, b) => a - b));
    expect(new Set(views.map((view) => view.progress!.total))).toEqual(new Set([12]));
  });

  it("keeps settings saved before this one existed, and refuses a number out of range", async () => {
    expect(await getDriveSettings()).toMatchObject({ uploadConcurrency: 4, paused: false });
    for (const bad of [0, 33, 2.5]) await expect(saveDriveSettings({ uploadConcurrency: bad })).rejects.toThrow();
    await saveDriveSettings({ uploadConcurrency: 32 });
    await restartWith([]);
    expect((await getDriveSettings()).uploadConcurrency).toBe(32);
    expect(await phoneDriveView()).toMatchObject({ uploadConcurrency: 32, uploadsMax: 32 });
  });
});

describe("Drive sync regressions", () => {
  async function syncOneFile(): Promise<void> {
    await local("acct/Image/100_1.jpg", "picture");
    await connect(box.drive, ["acct"]);
    await sync();
  }

  /** Points the app at a token endpoint that holds every request until the test answers it. */
  async function heldTokens() {
    const waiting: ServerResponse[] = [];
    const server = await listen((_req, res) => void waiting.push(res));
    process.env.GATHER_DRIVE_TOKEN_URL = `http://127.0.0.1:${server.port}/token`;
    const request = async () => {
      await until(() => waiting.length);
      return waiting.shift()!;
    };
    return { request, close: server.close };
  }

  it("answers every caller with the whole catalog while it is still loading", async () => {
    await syncOneFile();
    clearDriveSingletons();
    const [, accounts, files] = await Promise.all([getDriveCatalogVersion(), listDriveAccounts(), listDriveAccountFiles("acct")]);
    expect([accounts.length, files.length]).toEqual([1, 1]);
  });

  it("keeps the catalog version through a sync that changes nothing", async () => {
    await syncOneFile();
    await sync();
    const version = await getDriveCatalogVersion();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await sync();
    expect(await getDriveCatalogVersion()).toBe(version);
  });

  it("uploads an account again after its folder was removed from Drive", async () => {
    await syncOneFile();
    expect(box.drive.uploadCount).toBe(1);
    box.drive.nodes.clear();
    await sync();
    expect(box.drive.uploadCount).toBe(2);
  });

  it("does not call the sign-in expired when Google fails to refresh it", async () => {
    await connect(box.drive);
    box.drive.validToken = "no longer the one on file";
    const tokens = await heldTokens();
    const pass = sync();
    (await tokens.request()).writeHead(500).end();
    const status = await pass;
    expect(status).toMatchObject({ state: "error", auth: { expired: false } });
    expect(status.retryAt).not.toBeNull();
    await tokens.close();
  });

  it("stays signed out when a token refresh finishes after signing out", async () => {
    await signInViaLoopback(box.drive);
    const tokens = await heldTokens();
    const refresh = getValidDriveAccessToken(true);
    const response = await tokens.request();
    await signOutDrive();
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: "late", expires_in: 3600 }));
    await refresh;
    expect((await getDriveAuthPublic()).connected).toBe(false);
    await tokens.close();
  });
});
