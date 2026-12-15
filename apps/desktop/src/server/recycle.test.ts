import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listRecycleBin, parseRecycleRecord, recycleRecord, restoreFromRecycleBin, sendToRecycleBin } from "@/server/recycle";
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
    expect((await listRecycleBin(bin)).map((item) => item.originalPath).sort()).toEqual([a, b].sort());

    // The place is taken again: the copy in the bin stays where it is.
    await writeFile(b, "new");
    expect(await restoreFromRecycleBin([b])).toEqual([false]);
    expect(await readFile(b, "utf8")).toBe("new");
    expect((await readdir(bin)).filter((name) => name.startsWith("$R"))).toHaveLength(2);
  });
});
