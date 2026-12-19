import { execFileSync } from "node:child_process";
import { mkdtemp, open, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listRecycleBin, parseRecycleRecord, recycleRecord, restoreFolderFromRecycleBin, restoreFromRecycleBin, sendFolderToRecycleBin, sendToRecycleBin } from "@/server/recycle";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
let previous: string | undefined;
let bin: string;

beforeAll(() => {
  previous = process.env.GATHER_TEST_RECYCLE_DIR;
  bin = join(box.root, "bin");
  process.env.GATHER_TEST_RECYCLE_DIR = bin;
});

afterAll(() => {
  if (previous === undefined) delete process.env.GATHER_TEST_RECYCLE_DIR;
  else process.env.GATHER_TEST_RECYCLE_DIR = previous;
});

describe("recycle records", () => {
  it("reads back what it writes, and Windows 8's fixed-length records", () => {
    const at = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    expect(parseRecycleRecord(recycleRecord("C:\\Photos\\a\\Image\\1_1.jpg", 10, at))).toEqual({
      originalPath: "C:\\Photos\\a\\Image\\1_1.jpg",
      deletedAt: at.getTime(),
    });
    const v1 = Buffer.alloc(24 + 520);
    v1.writeBigInt64LE(BigInt(1), 0);
    v1.writeBigInt64LE(BigInt("116444736000000000"), 16);
    v1.write("D:\\x.png\0", 24, "utf16le");
    expect(parseRecycleRecord(v1)).toEqual({ originalPath: "D:\\x.png", deletedAt: 0 });
    expect(parseRecycleRecord(Buffer.alloc(8))).toBeNull();
    expect(parseRecycleRecord(Buffer.alloc(40, 7))).toBeNull();
  });
});

/** The record holds the real place, which Windows may spell out where the temporary folder has a short name. */
const whereItWas = async (path: string) => join(await realpath(dirname(path)), basename(path));

describe("restoreFromRecycleBin", () => {
  it("puts files back where they were, newest copy first, and never over a file that is there again", async () => {
    const a = await put(box.media, "acct/Image/1_1.jpg", "first");
    const b = await put(box.media, "acct/Video/2_1.mp4", "video");
    expect(await sendToRecycleBin([a, b])).toEqual([true, true]);
    // The same path deleted again later: Undo means the later one.
    await put(box.media, "acct/Image/1_1.jpg", "second");
    expect(await sendToRecycleBin([a])).toEqual([true]);
    expect(await listRecycleBin(bin)).toHaveLength(3);

    const missing = join(box.media, "acct/Image/never.jpg");
    expect(await restoreFromRecycleBin([a, missing])).toEqual([true, false]);
    expect(await readFile(a, "utf8")).toBe("second");
    expect((await listRecycleBin(bin)).map((item) => item.originalPath).sort()).toEqual((await Promise.all([a, b].map(whereItWas))).sort());

    // The place is taken again: the copy in the bin stays where it is.
    await writeFile(b, "new");
    expect(await restoreFromRecycleBin([b])).toEqual([false]);
    expect(await readFile(b, "utf8")).toBe("new");
    expect((await readdir(bin)).filter((name) => name.startsWith("$R"))).toHaveLength(2);
  });
});

describe("a library reached through a link", () => {
  it("finds what Windows recorded under its real place", async () => {
    const real = await put(box.root, "real-library/acct/Image/1_1.jpg", "picture");
    await symlink(join(box.root, "real-library"), join(box.root, "linked-library"), "junction");
    const linked = join(box.root, "linked-library", "acct");
    expect(await sendToRecycleBin([real])).toEqual([true]);
    expect(await restoreFromRecycleBin([join(linked, "Image", "1_1.jpg")])).toEqual([true]);
    expect(await sendFolderToRecycleBin(join(box.root, "real-library", "acct"))).toEqual({ ok: true });
    expect(await restoreFolderFromRecycleBin(linked)).toBe(true);
    expect(await readFile(real, "utf8")).toBe("picture");
  });
});

// The real thing, on a folder of its own: the last word on whether a deleted folder can be had back.
// Side by side, as each has a folder of its own and most of its time goes to starting PowerShell.
describe.runIf(process.platform === "win32")("a folder and Windows' own Recycle Bin", { concurrent: true }, () => {
  beforeAll(() => {
    delete process.env.GATHER_TEST_RECYCLE_DIR;
  });
  afterAll(() => {
    process.env.GATHER_TEST_RECYCLE_DIR = bin;
  });

  async function withRealBin(test: (root: string) => Promise<void>) {
    const root = await mkdtemp(join(box.root, "real-"));
    try {
      await test(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  // The long name makes a path over 260 characters, where Windows itself would delete the folder for good.
  it.each(["grabberx_test", "grabberx.test", "grabberx テスト ' & (1)"])("goes there whole and comes back whole: %s", async (name) => {
    await withRealBin(async (root) => {
      const folder = join(root, name);
      await put(folder, "archive.sqlite3", "ledger");
      await put(folder, "Image/1_1.jpg", "picture");
      await put(folder, `Video/${"v".repeat(180)}.mp4`, "video");
      await put(root, "neighbour/Image/1_1.jpg", "untouched");
      const before = (await readdir(folder, { recursive: true })).sort();

      expect(await sendFolderToRecycleBin(folder)).toEqual({ ok: true });
      expect(await readdir(root)).toEqual(["neighbour"]);
      expect(await restoreFolderFromRecycleBin(folder)).toBe(true);
      expect((await readdir(folder, { recursive: true })).sort()).toEqual(before);
      expect(await readFile(join(folder, "Image", "1_1.jpg"), "utf8")).toBe("picture");
      expect(await readFile(join(root, "neighbour", "Image", "1_1.jpg"), "utf8")).toBe("untouched");
    });
  }, 60_000);

  it("never loses a single file with a long path", async () => {
    await withRealBin(async (root) => {
      const file = await put(root, `${"d".repeat(60)}/${"v".repeat(200)}.mp4`, "video");
      expect(await sendToRecycleBin([file])).toEqual([true]);
      expect(await readdir(join(root, "d".repeat(60)))).toEqual([]);
      expect(await restoreFromRecycleBin([file])).toEqual([true]);
      expect(await readFile(file, "utf8")).toBe("video");
    });
  }, 60_000);

  it("is something Windows knows as deleted, and Explorer's own Restore brings it back", async () => {
    await withRealBin(async (root) => {
      const folder = join(root, "grabberx_explorer");
      await put(folder, "Image/1_1.jpg", "picture");
      expect(await sendFolderToRecycleBin(folder)).toEqual({ ok: true });
      const shell = (script: string) =>
        execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$bin = (New-Object -ComObject Shell.Application).Namespace(10); $item = @($bin.Items() | Where-Object { $_.Name -eq 'grabberx_explorer' })[0]; ${script}`], { encoding: "utf8" }).trim();
      expect(shell("[Text.Encoding]::UTF8.GetBytes($bin.GetDetailsOf($item, 1)).Length -gt 0")).toBe("True");
      // Explorer does it after the verb returns, and only while the process that asked is still there.
      shell(`$item.InvokeVerb('undelete'); for ($i = 0; $i -lt 100 -and -not (Test-Path -LiteralPath '${folder}'); $i++) { Start-Sleep -Milliseconds 50 }`);
      expect(await readFile(join(folder, "Image", "1_1.jpg"), "utf8")).toBe("picture");
    });
  }, 60_000);

  it("loses nothing when a file in it is open", async () => {
    await withRealBin(async (root) => {
      const folder = join(root, "grabberx_open");
      await put(folder, "Image/1_1.jpg", "picture");
      const second = await put(folder, "Image/2_1.jpg", "picture");
      const handle = await open(second, "r");
      const sent = await sendFolderToRecycleBin(folder);
      await handle.close();
      expect(sent).toEqual({ ok: false, reason: "failed" });
      expect((await readdir(join(folder, "Image"))).sort()).toEqual(["1_1.jpg", "2_1.jpg"]);
    });
  }, 60_000);

  it("refuses a file, a missing folder and a network path", async () => {
    await withRealBin(async (root) => {
      const file = await put(root, "a.jpg");
      for (const path of [file, join(root, "missing"), "\\\\localhost\\nowhere\\folder"]) expect((await sendFolderToRecycleBin(path)).ok, path).toBe(false);
      expect((await stat(file)).isFile()).toBe(true);
    });
  }, 60_000);
});
