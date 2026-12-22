import { fetchDriveGrant } from "../core/api";
import type { Session } from "../core/api";
import { acceptDriveGrant } from "../../modules/drive-viewer";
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
vi.mock("react", () => ({ useSyncExternalStore: (_: unknown, read: () => unknown) => read() }));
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
    expect(JSON.parse(disk.get("cache/drive-changes.json")!)).toEqual({ root: "root", token: "t1", grant: "g" });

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

describe("the first time Drive is set up", () => {
  const session = { baseUrl: "https://pc", token: "t" } as Session;
  const grantOf = (id: string) => ({ id, rootFolderId: "root", hidden: [], expired: false });
  /** What the PC answers to the phone's next ask. */
  const hand = (id: string) => {
    vi.mocked(fetchDriveGrant).mockResolvedValueOnce({ ok: true, id, sealed: { ephemeral: "", nonce: "", data: "" } });
    vi.mocked(acceptDriveGrant).mockResolvedValueOnce(grantOf(id));
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const paths = (drive: typeof import("./drive")) => drive.useDrive().files?.map((file) => file.path) ?? null;
  const locked = { ...photo("a"), locked: true };

  beforeEach(() => {
    disk.clear();
    vi.useRealTimers();
    for (const mock of [native.readGrant, native.list, native.startToken, native.changes, vi.mocked(fetchDriveGrant), vi.mocked(acceptDriveGrant)]) mock.mockReset();
    native.readGrant.mockResolvedValue(null as never);
    native.startToken.mockResolvedValue({ token: "t1" });
    vi.resetModules();
  });

  it("lists Drive while the PC is still there, so the first time away starts with it", async () => {
    native.list.mockResolvedValue({ files: [folder, photo("a")] });
    const drive = await import("./drive");
    hand("g1");
    await drive.syncDriveAccess(session, true);
    await settled();
    expect(paths(drive)).toEqual(["a.jpg"]);
    expect(disk.has("cache/drive-files.json")).toBe(true);
  });

  it("asks again soon while the PC has nothing to give yet", async () => {
    native.list.mockResolvedValue({ files: [folder, photo("a")] });
    const drive = await import("./drive");
    vi.mocked(fetchDriveGrant).mockResolvedValueOnce({ refused: "Google Drive isn't ready on the PC." });
    await drive.syncDriveAccess(session, true);
    expect(drive.useDrive().held).toBe(false);
    await drive.syncDriveAccess(session, true);
    expect(fetchDriveGrant).toHaveBeenCalledTimes(1);
    vi.useFakeTimers({ now: Date.now() + 10_000, toFake: ["Date"] });
    hand("g1");
    await drive.syncDriveAccess(session, true);
    expect(drive.useDrive().held).toBe(true);
  });

  it("shows what it had no key for once the PC handed one over", async () => {
    // Drive's folder exists before the encryption key is made, so the first access can come without one.
    native.list.mockResolvedValueOnce({ files: [folder, locked] });
    const drive = await import("./drive");
    hand("g1");
    await drive.syncDriveAccess(session, true);
    await settled();
    expect(paths(drive)).toEqual([]);
    expect(drive.useDrive().locked).toBe(true);

    vi.useFakeTimers({ now: Date.now() + 10 * 60_000, toFake: ["Date"] });
    native.list.mockResolvedValueOnce({ files: [folder, photo("a")] });
    native.changes.mockResolvedValue({ changes: [], newStartPageToken: "t1" });
    hand("g2");
    await drive.syncDriveAccess(session, true);
    await settled();
    await drive.listDrive(true);
    expect(paths(drive)).toEqual(["a.jpg"]);
    expect(drive.useDrive().locked).toBe(false);
  });

  it("shows the first list as it comes, and says it isn't all", async () => {
    native.readGrant.mockResolvedValue(grantOf("g1"));
    native.list.mockResolvedValueOnce({ files: [folder, photo("a")], nextPageToken: "p2" }).mockResolvedValueOnce({ error: "offline" });
    const drive = await import("./drive");
    await drive.listDrive();
    expect(paths(drive)).toEqual(["a.jpg"]);
    expect(drive.useDrive()).toMatchObject({ partial: true, listing: false, problem: "offline" });
    expect(disk.has("cache/drive-files.json")).toBe(false);

    native.list.mockResolvedValueOnce({ files: [folder, photo("a")], nextPageToken: "p2" }).mockResolvedValueOnce({ files: [photo("b")] });
    await drive.listDrive(true);
    expect(paths(drive)).toEqual(["a.jpg", "b.jpg"]);
    expect(drive.useDrive()).toMatchObject({ partial: false, problem: null });
  });

  it("makes the screens' list again when Android cleared only that from the cache", async () => {
    native.readGrant.mockResolvedValue(grantOf("g1"));
    native.list.mockResolvedValueOnce({ files: [folder, photo("a")] });
    await (await import("./drive")).listDrive();
    disk.delete("cache/drive-files.json");
    vi.resetModules();
    const drive = await import("./drive");
    native.changes.mockResolvedValueOnce({ changes: [], newStartPageToken: "t1" });
    await drive.listDrive();
    expect(paths(drive)).toEqual(["a.jpg"]);
  });

  it("asks for the access again after the keystore had no answer", async () => {
    const drive = await import("./drive");
    expect(await drive.ensureDriveGrant()).toBeNull();
    native.readGrant.mockResolvedValueOnce(grantOf("g1"));
    expect(await drive.ensureDriveGrant()).toMatchObject({ id: "g1" });
  });
});
