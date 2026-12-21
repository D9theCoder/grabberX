import { afterEach, describe, expect, it } from "vitest";
import { DRIVE_FOLDER_MIME, sealedSize } from "@grabberx/shared/lib/drive-remote";
import { fetchDriveGrant, originalSource, thumbSources } from "./api";
import { applyDriveChanges, driveCopyOf, driveFilesOf, mergeDriveFiles, readsDrive, withoutHidden } from "./drive-files";
import type { DriveFile, NativeDriveItem } from "./drive-files";
import { fileKey } from "./file-key";
import type { Listing } from "./listing";
import { ThumbEngine } from "./thumb-engine";

const folder = (id: string, name: string, parent: string): NativeDriveItem => ({ id, name, mimeType: DRIVE_FOLDER_MIME, parents: [parent] });
const plain = (id: string, name: string, parent: string, over: Partial<NativeDriveItem> = {}): NativeDriveItem => ({
  id,
  name,
  mimeType: "image/jpeg",
  size: "100",
  parents: [parent],
  appProperties: { gatherMtime: "5000" },
  ...over,
});
const layout = { size: 2000, thumbBytes: 40, blockBytes: 1024 };
const sealed = (id: string, path: string, parent: string, over: Partial<NativeDriveItem> = {}): NativeDriveItem => ({
  id,
  name: "x.gbx",
  mimeType: "application/octet-stream",
  size: String(sealedSize(layout)),
  parents: [parent],
  appProperties: { gbx: "1", gbxKey: "0011223344556677", gbxSalt: "salt_-1" },
  record: { p: path, s: layout.size, m: 5000, t: layout.thumbBytes, b: layout.blockBytes, w: 3, h: 4 },
  ...over,
});
const tree = [folder("alice", "alice", "root"), folder("image", "Image", "alice")];
const sealedFolder: NativeDriveItem = {
  id: "bob",
  name: "scrambled",
  mimeType: DRIVE_FOLDER_MIME,
  parents: ["root"],
  appProperties: { gbx: "1" },
  record: { a: "bob" },
};
const pathsOf = (files: readonly DriveFile[]) => files.map((file) => `${file.account}/${file.path}`).sort();

describe("driveFilesOf", () => {
  it("finds plain and encrypted files by the folders above them", () => {
    const files = driveFilesOf([...tree, sealedFolder, plain("p", "1_1.jpg", "image"), sealed("s", "Video/2_1.mp4", "bob")], "root", []);
    expect(pathsOf(files)).toEqual(["alice/Image/1_1.jpg", "bob/Video/2_1.mp4"]);
    expect(files[1]).toEqual({
      fileId: "s",
      account: "bob",
      path: "Video/2_1.mp4",
      size: 2000,
      mtime: 5000,
      kind: "video",
      width: 3,
      height: 4,
      sealed: { key: "0011223344556677", salt: "salt_-1", block: 1024, thumb: 40 },
    });
  });

  it("leaves out what isn't under grabberX's folder, what was deleted on the PC, and what isn't media", () => {
    const items = [
      ...tree,
      folder("stray", "stray", "elsewhere"),
      plain("a", "1_1.jpg", "image"),
      plain("b", "2_1.jpg", "stray"),
      plain("c", "3_1.jpg", "image"),
      plain("d", "archive.sqlite3", "alice"),
      plain("e", "4_1.jpg", "root"),
    ];
    expect(pathsOf(driveFilesOf(items, "root", ["Alice/Image/3_1.JPG"]))).toEqual(["alice/Image/1_1.jpg"]);
  });

  it("survives folders that contain each other", () => {
    const loop = [folder("a", "a", "b"), folder("b", "b", "a"), plain("p", "1_1.jpg", "a")];
    expect(driveFilesOf(loop, "root", [])).toEqual([]);
  });

  it.each<[string, Partial<NativeDriveItem>]>([
    ["has no key here", { locked: true, record: undefined }],
    ["was cut short", { size: "900" }],
    ["doesn't say its key", { appProperties: { gbx: "1", gbxSalt: "s" } }],
    ["doesn't say its salt", { appProperties: { gbx: "1", gbxKey: "k" } }],
    ["has a record of another shape", { record: { p: 5 } }],
    ["names a path outside its account", { record: { p: "../x/1.jpg", s: 2000, m: 1, t: 40, b: 1024 } }],
  ])("leaves out an encrypted file that %s", (_why, over) => {
    expect(driveFilesOf([sealedFolder, sealed("s", "Image/1_1.jpg", "bob", over)], "root", [])).toEqual([]);
  });

  it("takes the newest of two copies, and the encrypted one of two alike", () => {
    const old = plain("old", "1_1.jpg", "image", { appProperties: { gatherMtime: "4000" } });
    const same = plain("same", "1_1.jpg", "image");
    const locked = sealed("enc", "Image/1_1.jpg", "alice");
    for (const items of [[old, same, locked], [locked, same, old]]) {
      expect(driveFilesOf([...tree, ...items], "root", []).map((file) => file.fileId)).toEqual(["enc"]);
    }
  });
});

describe("withoutHidden", () => {
  it("drops what the PC deleted since, and keeps the same list when nothing was", () => {
    const files = driveFilesOf([...tree, plain("a", "1_1.jpg", "image"), plain("b", "2_1.jpg", "image")], "root", []);
    expect(pathsOf(withoutHidden(files, ["ALICE/image/1_1.jpg"]))).toEqual(["alice/Image/2_1.jpg"]);
    expect(withoutHidden(files, ["alice/Image/9_1.jpg"])).toBe(files);
  });
});

describe("mergeDriveFiles", () => {
  const entry = { id: "Alice/Image/1_1.jpg", account: "Alice", folder: "Image", filename: "1_1.jpg", kind: "image" as const, size: 100, mtime: 1, v: "64-1" };
  const listing: Listing = {
    version: "1",
    fetchedAt: 1,
    accounts: [{ folder: "Alice", layout: "byType", imageCount: 1, videoCount: 0, totalBytes: 100 }],
    files: [entry],
  };
  const session = { baseUrl: "http://pc", token: "t" };
  const files = driveFilesOf(
    [...tree, sealedFolder, plain("a", "1_1.jpg", "image"), plain("b", "2_1.jpg", "image"), sealed("s", "Video/2 #1.mp4", "bob")],
    "root",
    [],
  );
  afterEach(() => void mergeDriveFiles(null, null, ""));

  it("adds what only Drive has, in the library's own spelling, and changes nothing while the PC is there", () => {
    expect(mergeDriveFiles(listing, null, "app.drive")).toBe(listing);
    expect(driveCopyOf(entry.id)).toBeNull();
    const merged = mergeDriveFiles(listing, files, "app.drive")!;
    expect(merged.files.map((file) => file.id)).toEqual([entry.id, "Alice/Image/2_1.jpg", "bob/Video/2 #1.mp4"]);
    expect(merged.accounts.map((account) => [account.folder, account.imageCount, account.videoCount])).toEqual([["Alice", 2, 0], ["bob", 0, 1]]);
    expect(merged.files[0]).toBe(entry);
    expect(driveCopyOf(entry.id)?.uri).toBe("content://app.drive/file/a/1_1.jpg?s=100");
  });

  it("works with no library saved, and doesn't open a file of another size under the same name", () => {
    expect(mergeDriveFiles(null, files, "app.drive")!.files).toHaveLength(3);
    mergeDriveFiles({ ...listing, files: [{ ...entry, size: 99 }] }, files, "app.drive");
    expect(driveCopyOf(entry.id)).toBeNull();
  });

  it("still lists what only Drive has without internet, but reads nothing from it", () => {
    const merged = mergeDriveFiles(listing, files, "app.drive", false)!;
    expect(merged.files).toHaveLength(3);
    expect(merged.files.map((file) => driveCopyOf(file.id))).toEqual([null, null, null]);
  });

  it("finds a whole file kept on the phone before anything that needs a network", () => {
    const uris = (away: boolean) => thumbSources(session, entry, null, away, "file:///kept.jpg").map((source) => source().uri);
    expect(uris(true)[0]).toBe("file:///kept.jpg");
    expect(uris(false)[1]).toBe("file:///kept.jpg");
    // A video is no picture of itself.
    expect(thumbSources(session, { ...entry, kind: "video" }, null, true, "file:///kept.mp4").map((source) => source().uri)).not.toContain("file:///kept.mp4");
  });

  it("shows every album whole while away, when some thumbnails are saved and the rest are only on Drive", async () => {
    mergeDriveFiles(listing, files, "app.drive");
    const saved = entry;
    const unsaved = { account: "bob", folder: "Video", filename: "2 #1.mp4", v: "1", kind: "video" as const, id: "bob/Video/2 #1.mp4" };
    const thumbs = new ThumbEngine({
      session,
      store: {
        list: () => [fileKey(saved)],
        uri: (name) => `file:///thumbs/${name}`,
        remove: () => {},
        rename: () => {},
        transfer: async () => {},
        freeBytes: () => 0,
      },
      pc: { check: async () => {}, probe: async () => ({ status: 200 }) },
      onSavedAll: () => {},
      onRevoked: () => {},
    });
    thumbs.load();
    const first = (file: typeof saved | typeof unsaved) => thumbSources(session, file, thumbs.thumbUri(file), true)[0]!().uri;
    expect(first(saved)).toBe(`file:///thumbs/${fileKey(saved)}`);
    expect(first(unsaved)).toBe(driveCopyOf(unsaved.id)!.thumb);
    // Only the one that isn't saved is fetched ahead from Drive (`useDriveAhead` asks the same way).
    expect([saved, unsaved].filter((file) => !thumbs.thumbUri(file))).toEqual([unsaved]);
    mergeDriveFiles(listing, null, "");
  });

  it("gives the native side what it needs to open an encrypted file, but no secret", () => {
    mergeDriveFiles(listing, files, "app.drive");
    const copy = driveCopyOf("bob/Video/2 #1.mp4")!;
    expect(copy.uri).toBe("content://app.drive/file/s/2%20%231.mp4?s=2000&k=0011223344556677&r=salt_-1&b=1024&t=40");
    expect(copy.thumb).toBe(copy.uri.replace("/file/", "/thumb/"));
  });

  it("opens from Drive while the PC is away, after a copy saved on the phone", () => {
    mergeDriveFiles(listing, files, "app.drive");
    expect(originalSource(session, entry)).toEqual({ uri: "content://app.drive/file/a/1_1.jpg?s=100", headers: {}, cacheKey: "drive:Alice/Image/1_1.jpg:64-1" });
    const uris = thumbSources(session, entry, "file:///saved.jpg", true).map((source) => source().uri);
    expect(uris.slice(0, 3)).toEqual(["file:///saved.jpg", "content://app.drive/thumb/a/1_1.jpg?s=100", "content://app.drive/file/a/1_1.jpg?s=100"]);
    mergeDriveFiles(listing, null, "");
    expect(originalSource(session, entry).uri).toMatch(/^http:\/\/pc\//);
  });
});

describe("fetchDriveGrant", () => {
  const session = { baseUrl: "http://pc.test", token: "t" };
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const box = { ephemeral: "e", nonce: "n", data: "d" };

  it("hands over the sealed access as it came, or that the one held is current", async () => {
    expect(await fetchDriveGrant(session, "key", null, answer(200, { ok: true, id: "1", sealed: box }))).toEqual({ ok: true, id: "1", sealed: box });
    expect(await fetchDriveGrant(session, "key", "1", answer(200, { ok: true, id: "1" }))).toEqual({ ok: true, id: "1" });
  });

  it("says no when the PC does, so the phone drops what it holds", async () => {
    for (const status of [403, 409]) expect(await fetchDriveGrant(session, "key", null, answer(status, { error: "No." }))).toEqual({ refused: "No." });
    expect(await fetchDriveGrant(session, "key", null, answer(200, { ok: true, id: null }))).toHaveProperty("refused");
  });

  it("throws on anything else, so what is held stays", async () => {
    for (const status of [404, 500, 503]) await expect(fetchDriveGrant(session, "key", "1", answer(status, { error: "Hm." }))).rejects.toThrow();
    await expect(fetchDriveGrant(session, "key", "1", answer(200, { ok: true }))).rejects.toThrow();
  });
});

describe("readsDrive", () => {
  const base = { unreachable: false, answered: false, failed: false, lastAway: false };
  it("goes to Drive while the PC can't be reached", () => {
    expect(readsDrive({ ...base, unreachable: true, failed: true, answered: true })).toBe(true);
  });
  it("goes to Drive at the start when the PC couldn't be reached last time", () => {
    expect(readsDrive({ ...base, lastAway: true })).toBe(true);
  });
  it("waits for the PC at the start when it answered last time", () => {
    expect(readsDrive(base)).toBe(false);
  });
  it("stops once the PC answers or says something went wrong", () => {
    expect(readsDrive({ ...base, lastAway: true, answered: true })).toBe(false);
    expect(readsDrive({ ...base, lastAway: true, failed: true })).toBe(false);
  });
});

describe("thumbnails of encrypted copies", () => {
  it("never fetch the whole encrypted file for a tile whose preview failed", () => {
    const listing: Listing = { version: "v", fetchedAt: 0, accounts: [], files: [] };
    const file: DriveFile = { fileId: "s1", account: "alice", path: "p.jpg", size: 2000, mtime: 1, kind: "image", sealed: { key: "00", salt: "s", block: 1024, thumb: 40 } };
    mergeDriveFiles(listing, [file], "app.drive");
    const copy = driveCopyOf("alice/p.jpg")!;
    expect(copy.wholeAsThumb).toBe(false);
    const session = { baseUrl: "http://pc", token: "t" };
    const entry = { account: "alice", folder: "", filename: "p.jpg", v: "1", kind: "image" as const, id: "alice/p.jpg" };
    const uris = thumbSources(session, entry, null, true).map((source) => source().uri);
    expect(uris.filter((uri) => uri.startsWith("content://"))).toEqual([copy.thumb]);
    mergeDriveFiles(listing, null, "");
  });
});

describe("applyDriveChanges", () => {
  const items = [folder("alice", "alice", "root"), plain("a", "a.jpg", "alice"), plain("b", "b.jpg", "alice")];

  it("takes out what was removed or trashed, replaces what changed and adds what is new", () => {
    const after = applyDriveChanges(items, [
      { fileId: "a", removed: true },
      { fileId: "b", file: { ...plain("b", "b.jpg", "alice"), trashed: true } },
      { fileId: "alice", file: folder("alice", "alicia", "root") },
      { fileId: "c", file: plain("c", "c.jpg", "alice") },
    ]);
    expect(after.map((item) => item.id)).toEqual(["alice", "c"]);
    expect(after[0]!.name).toBe("alicia");
    expect("trashed" in after[1]!).toBe(false);
  });

  it("moves every file under a renamed account folder", () => {
    const after = applyDriveChanges(items, [{ fileId: "alice", file: folder("alice", "alicia", "root") }]);
    expect(driveFilesOf(after, "root", []).map((file) => file.account)).toEqual(["alicia", "alicia"]);
  });

  it("is the same list when nothing changed", () => {
    expect(applyDriveChanges(items, [])).toBe(items);
  });

  it("backfills missing video duration from Drive onto an existing PC listing entry", () => {
    const base: Listing = {
      version: "1",
      fetchedAt: 1,
      accounts: [{ folder: "alice", layout: "byType", imageCount: 0, videoCount: 1, totalBytes: 500 }],
      files: [{ id: "alice/Video/1.mp4", account: "alice", folder: "Video", filename: "1.mp4", kind: "video", size: 500, mtime: 1000, v: "1f4-3e8" }],
    };
    const drive = driveFilesOf(
      [
        folder("alice", "alice", "root"),
        folder("vid", "Video", "alice"),
        {
          id: "f1",
          name: "1.mp4",
          mimeType: "video/mp4",
          size: "500",
          modifiedTime: "2026-01-01T00:00:00.000Z",
          parents: ["vid"],
          videoMediaMetadata: { width: 1280, height: 720, durationMillis: "14500" },
        },
      ],
      "root",
      [],
    );
    const merged = mergeDriveFiles(base, drive, "auth", true)!;
    expect(merged.files[0]?.duration).toBe(14.5);
  });
});
