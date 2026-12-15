import { mkdir, readdir, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fileSandbox, put, putArchive } from "@/test/kit";

const box = fileSandbox();
const busy = vi.hoisted(() => ({ folder: "", drive: false }));
vi.mock("@/server/run-queue", () => ({
  runQueue: { whenReady: async () => {}, list: () => [], findActive: (folder: string) => (folder === busy.folder ? { id: "1", status: "running" } : undefined) },
}));
vi.mock("@/server/drive/settings", async (original) => ({ ...(await original<object>()), isDriveEnabled: async () => busy.drive }));

const { deleteAccountFolder, removeIfEmpty, restoreAccountFolder, wasJustRemoved } = await import("@/server/account-removal");
const { recycleAccountFiles, restoreAccountFiles } = await import("@/server/file-commands");
const { listAccounts } = await import("@/server/library");
const { claimFolders } = await import("@/server/library-commands");
const { getSettings, saveSettings } = await import("@/server/store");
const { createAlbum, getAccountMarks, getAlbum, setFavorites } = await import("@/server/gallery-state");
const { findDriveFile, listDriveAccountFiles, recordDriveUploadedFile } = await import("@/server/drive/catalog");

let bin: string;
beforeAll(() => {
  bin = join(box.root, "bin");
  process.env.GATHER_TEST_RECYCLE_DIR = bin;
});
afterAll(() => {
  delete process.env.GATHER_TEST_RECYCLE_DIR;
});

const exists = async (path: string) => (await stat(path).catch(() => null)) !== null;
const at = (path: string) => join(box.media, path);
const binned = async () => (await readdir(bin).catch(() => [])).filter((name) => name.startsWith("$R")).length;

/** An account as grabberX leaves it, with a neighbour that must never be touched. */
async function account(name: string, files = ["Image/1_1.jpg", "Video/2_1.mp4"]): Promise<void> {
  await putArchive(box.media, name, ["twitter1_1", "twitter2_1"]);
  for (const file of files) await put(box.media, `${name}/${file}`, file);
}

beforeEach(async () => {
  busy.folder = "";
  busy.drive = false;
  await account("neighbour");
  await saveSettings({ removeEmptyAccounts: false, pausedAccounts: [] });
});

describe("deleteAccountFolder", () => {
  it("moves the folder whole to the Recycle Bin, and Undo brings back every file with the favorites, albums and pause", async () => {
    await account("alice");
    await setFavorites("alice", ["1"], true);
    const album = await createAlbum("Best", [{ account: "alice", key: "1" }, { account: "neighbour", key: "1" }]);
    await saveSettings({ pausedAccounts: ["alice", "neighbour"] });
    const before = (await readdir(at("alice"), { recursive: true })).sort();

    expect(await deleteAccountFolder("alice")).toEqual({ ok: true, data: { folder: "alice", onDrive: 0 } });
    expect(await exists(at("alice"))).toBe(false);
    expect((await listAccounts()).map((entry) => entry.folder)).toEqual(["neighbour"]);
    expect((await getSettings()).pausedAccounts).toEqual(["neighbour"]);
    expect((await getAccountMarks("alice")).favorites).toEqual([]);
    expect((await getAlbum(album.id))?.posts.map((post) => post.account)).toEqual(["neighbour"]);

    expect(await restoreAccountFolder("alice")).toEqual({ ok: true, data: { folder: "alice" } });
    expect((await readdir(at("alice"), { recursive: true })).sort()).toEqual(before);
    expect((await listAccounts()).map((entry) => entry.folder)).toEqual(["alice", "neighbour"]);
    expect((await getSettings()).pausedAccounts.sort()).toEqual(["alice", "neighbour"]);
    expect((await getAccountMarks("alice")).favorites).toEqual(["1"]);
    expect((await getAlbum(album.id))?.posts.map((post) => post.account).sort()).toEqual(["alice", "neighbour"]);
    // Once only.
    expect((await restoreAccountFolder("alice")).ok).toBe(false);
    await rm(at("alice"), { recursive: true });
  });

  it("never touches anything but an account's own folder inside the library", async () => {
    await put(box.root, "outside/archive.sqlite3");
    await put(box.root, "outside/Image/1_1.jpg");
    await put(box.media, "holiday/photo.jpg"); // The user's own: grabberX never made it.
    await put(box.media, "loose.jpg");
    await mkdir(at("src"), { recursive: true });
    const before = [await binned(), (await readdir(box.root, { recursive: true })).filter((name) => !name.startsWith("home")).sort()];
    for (const name of ["", " ", ".", "..", "../outside", "..\\outside", "/", "\\", "neighbour/Image", "neighbour\\Image", "neighbour/..", "holiday", "loose.jpg", "src", ".gather", "missing", "*", "neigh*", "C:", box.media, join(box.root, "outside")]) {
      expect((await deleteAccountFolder(name)).ok, JSON.stringify(name)).toBe(false);
    }
    for (const odd of [null, undefined, 3, ["neighbour"], {}]) expect((await deleteAccountFolder(odd as unknown as string)).ok).toBe(false);
    expect([await binned(), (await readdir(box.root, { recursive: true })).filter((name) => !name.startsWith("home")).sort()]).toEqual(before);
  });

  it("refuses a link to another folder, which is not the account", async () => {
    await put(box.root, "elsewhere/archive.sqlite3");
    await put(box.root, "elsewhere/Image/1_1.jpg");
    // A junction on Windows, as a symbolic link needs a right most users don't have.
    await symlink(join(box.root, "elsewhere"), at("linked"), "junction");
    expect((await deleteAccountFolder("linked")).ok).toBe(false);
    expect(await exists(join(box.root, "elsewhere", "Image", "1_1.jpg"))).toBe(true);
    expect(await exists(at("linked"))).toBe(true);
    await rm(at("linked"));
  });

  it("waits for a run, a rename or another delete of the same folder", async () => {
    await account("carol");
    busy.folder = "carol";
    expect(await deleteAccountFolder("carol")).toEqual({ ok: false, error: expect.stringContaining("queued or running") });
    busy.folder = "";
    const release = claimFolders("carol")!;
    expect((await deleteAccountFolder("carol")).ok).toBe(false);
    release();
    expect(await exists(at("carol/Image/1_1.jpg"))).toBe(true);
    const both = await Promise.all([deleteAccountFolder("carol"), deleteAccountFolder("carol")]);
    expect(both.filter((result) => result.ok)).toHaveLength(1);
  });

  it("leaves the copies on Google Drive alone and only stops listing them", async () => {
    busy.drive = true;
    await account("dora");
    const entry = { account: "dora", path: "Image/1_1.jpg", name: "1_1.jpg", id: "f1", size: 1, mtimeMs: 1, syncedAt: 1 } as unknown as Parameters<typeof recordDriveUploadedFile>[0];
    await recordDriveUploadedFile(entry);
    expect(await deleteAccountFolder("dora")).toEqual({ ok: true, data: { folder: "dora", onDrive: 1 } });
    expect(await findDriveFile("dora", "Image/1_1.jpg")).toBeNull();
    expect(await listDriveAccountFiles("dora", { includeHidden: true })).toHaveLength(1);
    expect((await restoreAccountFolder("dora")).ok).toBe(true);
    expect(await findDriveFile("dora", "Image/1_1.jpg")).not.toBeNull();
    await rm(at("dora"), { recursive: true });
  });

  it("does not bring a folder back over one that is there again", async () => {
    await account("erin");
    expect((await deleteAccountFolder("erin")).ok).toBe(true);
    await put(box.media, "erin/Image/9_1.jpg", "new");
    expect((await restoreAccountFolder("erin")).ok).toBe(false);
    expect(await readdir(at("erin/Image"))).toEqual(["9_1.jpg"]);
    await rm(at("erin"), { recursive: true });
  });
});

describe("removing an account with its last file", () => {
  it("is off unless it was turned on", async () => {
    await account("frank", []);
    expect((await getSettings()).removeEmptyAccounts).toBe(false);
    expect(await removeIfEmpty("frank")).toBe(false);
    expect(await exists(at("frank/archive.sqlite3"))).toBe(true);
  });

  it("goes only with the last file, and Undo brings back the file, the folder and its archive", async () => {
    await saveSettings({ removeEmptyAccounts: true });
    await account("gina");
    await put(box.media, "gina/Image/1_1.jpg.json", "{}");
    expect(await recycleAccountFiles("gina", ["Image/1_1.jpg"])).toEqual({ deleted: ["Image/1_1.jpg"], failed: [] });
    expect(await exists(at("gina/Video/2_1.mp4"))).toBe(true);

    expect(await recycleAccountFiles("gina", ["Video/2_1.mp4"])).toEqual({ deleted: ["Video/2_1.mp4"], failed: [], folderRemoved: true });
    expect(await exists(at("gina"))).toBe(false);
    expect(wasJustRemoved("gina")).toBe(true);
    expect(await restoreAccountFiles("gina", ["Video/2_1.mp4"])).toEqual({ restored: ["Video/2_1.mp4"], failed: [] });
    expect(await exists(at("gina/Video/2_1.mp4"))).toBe(true);
    expect(await exists(at("gina/archive.sqlite3"))).toBe(true);
    expect(wasJustRemoved("gina")).toBe(false);
  });

  it("keeps a folder with anything in it that grabberX didn't put there as a record", async () => {
    await saveSettings({ removeEmptyAccounts: true });
    const kept = ["Image/3_1.JPG", "Video/deep/er/3_1.mp4", "2024/3_1.webp", "notes.txt", "Image/3_1.jpg.part", "backup.zip", "song.mp3", "raw.CR2", "Image/data.json", "Image/archive.sqlite3"];
    for (const [index, file] of kept.entries()) {
      const name = `keep${index}`;
      await account(name, [file]);
      expect(await removeIfEmpty(name), file).toBe(false);
      expect(await exists(at(`${name}/${file}`)), file).toBe(true);
    }
    // A link could lead anywhere.
    await account("keeplink", []);
    await symlink(at("neighbour"), at("keeplink/more"), "junction");
    expect(await removeIfEmpty("keeplink")).toBe(false);
    expect(await exists(at("neighbour/Image/1_1.jpg"))).toBe(true);
  });

  it("keeps a folder while it downloads, and one with files that are only on Google Drive", async () => {
    await saveSettings({ removeEmptyAccounts: true });
    await account("henry", []);
    busy.folder = "henry";
    expect(await removeIfEmpty("henry")).toBe(false);
    busy.folder = "";
    busy.drive = true;
    const entry = { account: "henry", path: "Image/7_1.jpg", name: "7_1.jpg", id: "f7", size: 1, mtimeMs: 1, syncedAt: 1 } as unknown as Parameters<typeof recordDriveUploadedFile>[0];
    await recordDriveUploadedFile(entry);
    expect(await removeIfEmpty("henry")).toBe(false);
    expect(await exists(at("henry/archive.sqlite3"))).toBe(true);
  });
});
