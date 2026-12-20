import { beforeEach, describe, expect, it, vi } from "vitest";

// The phone's cache, in memory.
const disk = new Map<string, string>();
vi.mock("expo-file-system", () => {
  class File {
    readonly path: string;
    constructor(dir: string, name: string) {
      this.path = `${dir}/${name}`;
    }
    get exists() {
      return disk.has(this.path);
    }
    create() {
      disk.set(this.path, "");
    }
    delete() {
      disk.delete(this.path);
    }
    async text() {
      return disk.get(this.path) ?? "";
    }
    async write(text: string) {
      disk.set(this.path, text);
    }
  }
  return { File, Paths: { cache: "cache" } };
});
vi.mock("react", () => ({ useSyncExternalStore: () => null }));
vi.mock("../core/api", () => ({ fetchDriveGrant: vi.fn() }));

const native = {
  readGrant: vi.fn(async () => ({ id: "g", rootFolderId: "root", hidden: [], expired: false })),
  list: vi.fn(),
  startToken: vi.fn(),
  changes: vi.fn(),
};
vi.mock("../../modules/drive-viewer", () => ({
  driveViewerAvailable: true,
  readDriveGrant: () => native.readGrant(),
  acceptDriveGrant: vi.fn(),
  drivePublicKey: vi.fn(),
  forgetDriveGrant: vi.fn(),
  listDrivePage: (token: string | null) => native.list(token),
  driveChangesAvailable: () => true,
  driveStartToken: () => native.startToken(),
  driveChangesPage: (token: string) => native.changes(token),
}));

const folder = { id: "alice", name: "alice", mimeType: "application/vnd.google-apps.folder", parents: ["root"] };
const photo = (id: string) => ({ id, name: `${id}.jpg`, mimeType: "image/jpeg", size: "10", parents: ["alice"], appProperties: { gatherMtime: "1" } });

async function fresh() {
  vi.resetModules();
  const drive = await import("./drive");
  await drive.startDrive();
  return drive;
}

describe("listDrive", () => {
  beforeEach(() => {
    disk.clear();
    native.readGrant.mockClear();
    native.list.mockReset();
    native.startToken.mockReset();
    native.changes.mockReset();
  });

  it("lists everything once, then reads only what changed, writing nothing when nothing did", async () => {
    native.startToken.mockResolvedValue({ token: "t1" });
    native.list.mockResolvedValue({ files: [folder, photo("a")] });
    let drive = await fresh();
    await drive.listDrive(true);
    expect(native.startToken).toHaveBeenCalledTimes(1);
    expect(native.list).toHaveBeenCalledTimes(1);
    expect(JSON.parse(disk.get("cache/drive-changes.json")!)).toEqual({ root: "root", token: "t1" });

    // The app starts again: only what changed since t1 is read.
    drive = await fresh();
    native.changes.mockResolvedValueOnce({ changes: [{ fileId: "b", file: photo("b") }], newStartPageToken: "t2" });
    await drive.listDrive(true);
    expect(native.list).toHaveBeenCalledTimes(1);
    expect(native.changes).toHaveBeenCalledWith("t1");
    const saved = JSON.parse(disk.get("cache/drive-files.json")!) as { files: { path: string }[] };
    expect(saved.files.map((file) => file.path).sort()).toEqual(["a.jpg", "b.jpg"]);
    expect(JSON.parse(disk.get("cache/drive-changes.json")!).token).toBe("t2");

    // Nothing changed: the lists aren't written again.
    const before = disk.get("cache/drive-items.json");
    disk.set("cache/drive-items.json", `${before} `);
    native.changes.mockResolvedValueOnce({ changes: [], newStartPageToken: "t2" });
    await drive.listDrive(true);
    expect(disk.get("cache/drive-items.json")).toBe(`${before} `);
  });

  it("lists everything again when Google no longer knows where the last look ended", async () => {
    native.startToken.mockResolvedValue({ token: "t1" });
    native.list.mockResolvedValue({ files: [folder, photo("a")] });
    const drive = await fresh();
    await drive.listDrive(true);
    native.changes.mockResolvedValueOnce({ error: "stale" });
    native.startToken.mockResolvedValue({ token: "t9" });
    await drive.listDrive(true);
    expect(native.list).toHaveBeenCalledTimes(2);
    expect(JSON.parse(disk.get("cache/drive-changes.json")!).token).toBe("t9");
  });

  it("keeps what it has when Google can't be reached", async () => {
    native.startToken.mockResolvedValue({ token: "t1" });
    native.list.mockResolvedValue({ files: [folder, photo("a")] });
    const drive = await fresh();
    await drive.listDrive(true);
    native.changes.mockResolvedValueOnce({ error: "offline" });
    await drive.listDrive(true);
    expect(native.list).toHaveBeenCalledTimes(1);
    expect(JSON.parse(disk.get("cache/drive-changes.json")!).token).toBe("t1");
  });
});

describe("bootDrive", () => {
  beforeEach(() => {
    disk.clear();
    native.readGrant.mockClear();
    native.list.mockReset();
    native.startToken.mockReset();
    native.changes.mockReset();
  });

  it("skips AndroidKeyStore and drive-files.json at boot when the PC was reachable last time", async () => {
    disk.set("cache/drive-files.json", JSON.stringify({ root: "root", files: [{ fileId: "a", account: "alice", path: "a.jpg", size: 10, mtime: 1, kind: "image" }] }));
    vi.resetModules();
    const drive = await import("./drive");
    await drive.bootDrive();
    expect(native.readGrant).not.toHaveBeenCalled();

    // Still loads the grant when Drive is later asked to list.
    native.startToken.mockResolvedValue({ token: "t1" });
    native.list.mockResolvedValue({ files: [folder, photo("a")] });
    await drive.listDrive(true);
    expect(native.readGrant).toHaveBeenCalledTimes(1);
  });

  it("reads grant and cached files during boot when the PC was away last time", async () => {
    disk.set("cache/drive-away", "");
    disk.set("cache/drive-files.json", JSON.stringify({ root: "root", files: [{ fileId: "a", account: "alice", path: "a.jpg", size: 10, mtime: 1, kind: "image" }] }));
    vi.resetModules();
    const drive = await import("./drive");
    await drive.bootDrive();
    expect(native.readGrant).toHaveBeenCalledTimes(1);
  });
});
