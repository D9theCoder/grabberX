import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetWalks, listAccountMedia } from "@/server/gallery-media";
import { getAccountStats, moveAccountFolder } from "@/server/library";
import { completeMeta, knownMeta } from "@/server/media-index";
import { forgetTrees, readTree } from "@/server/media-tree";
import { saveSettings } from "@/server/store";
import { cachedThumbnail, getThumbnail, hasThumbnail, pruneThumbCache, roomToWarm, thumbCacheDir } from "@/server/thumbs";
import { fileSandbox, put } from "@/test/kit";

const asked: string[] = [];
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const stat = ((path: string, ...rest: []) => {
    asked.push(String(path));
    return actual.stat(path, ...rest);
  }) as typeof actual.stat;
  return { ...actual, default: { ...actual, stat }, stat };
});

const box = fileSandbox();
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const names = (tree: Awaited<ReturnType<typeof readTree>>) => tree.folders.flatMap(({ prefix, files }) => files.map((file) => `${prefix}${file.name}`)).sort();
const picture = (color: string) => sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).png().toBuffer();

beforeEach(() => void (asked.length = 0));

describe("readTree", () => {
  it("asks only new files for their size, and hands back the same tree while nothing changed", async () => {
    const root = join(box.media, "acct");
    for (const name of ["Image/1_1.jpg", "Image/2025/2_1.png", "Video/3_1.mp4", "Image/1_1.jpg.json", ".hidden/x.jpg"]) await put(box.media, `acct/${name}`);
    await settle();
    const first = await readTree(root);
    expect(names(first)).toEqual(["Image/1_1.jpg", "Image/2025/2_1.png", "Video/3_1.mp4"]);

    asked.length = 0;
    expect(await readTree(root)).toBe(first);
    expect(asked.filter((path) => /\.\w+$/.test(path))).toEqual([]);

    await put(box.media, "acct/Image/4_1.jpg");
    await settle();
    asked.length = 0;
    const second = await readTree(root);
    expect(names(second)).toEqual(["Image/1_1.jpg", "Image/2025/2_1.png", "Image/4_1.jpg", "Video/3_1.mp4"]);
    expect(asked.filter((path) => /\.\w+$/.test(path))).toEqual([join(root, "Image", "4_1.jpg")]);

    await fs.rm(join(root, "Image", "2025"), { recursive: true });
    await fs.rm(join(root, "Video", "3_1.mp4"));
    expect(names(await readTree(root))).toEqual(["Image/1_1.jpg", "Image/4_1.jpg"]);
  });

  it("sees a change made while it was reading", async () => {
    const root = join(box.media, "race");
    await put(box.media, "race/1_1.jpg");
    const early = readTree(root);
    await put(box.media, "race/2_1.jpg");
    expect(names(await readTree(root))).toEqual(["1_1.jpg", "2_1.jpg"]);
    await early;
  });

  it("reads a replaced file's size again after a refresh", async () => {
    const root = join(box.media, "edited");
    await put(box.media, "edited/1_1.jpg", "12");
    await settle();
    await readTree(root);
    await put(box.media, "edited/1_1.jpg", "12345");
    forgetTrees();
    expect((await readTree(root)).folders[0]!.files[0]!.size).toBe(5);
  });

  it("reads it again also when the refresh comes in the same millisecond as the last look", async () => {
    const root = join(box.media, "quick");
    await put(box.media, "quick/1_1.jpg", "12");
    await settle();
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      await readTree(root);
      await put(box.media, "quick/1_1.jpg", "12345");
      forgetTrees();
      expect((await readTree(root)).folders[0]!.files[0]!.size).toBe(5);
    } finally {
      now.mockRestore();
    }
  });

  it("gives the gallery and the counts the same files", async () => {
    await put(box.media, "same/Image/1_1.jpg", "123");
    await put(box.media, "same/Video/2_1.mp4", "12345");
    expect(await getAccountStats("same")).toEqual({ images: 1, videos: 1, bytes: 8 });
    expect((await listAccountMedia("same")).map((item) => item.path).sort()).toEqual(["Image/1_1.jpg", "Video/2_1.mp4"]);
    await fs.rm(join(box.media, "same/Image/1_1.jpg"));
    forgetWalks();
    expect((await listAccountMedia("same")).map((item) => item.path)).toEqual(["Video/2_1.mp4"]);
    expect(await getAccountStats("same")).toEqual({ images: 0, videos: 1, bytes: 5 });
  });
});

describe("a renamed account", () => {
  it("keeps its listing, picture sizes and thumbnails", async () => {
    await put(box.media, "before/archive.sqlite3");
    await put(box.media, "before/Image/1_1.png", await picture("#369"));
    await settle();
    const [root] = [join(box.media, "before")];
    const { folders } = await readTree(root);
    const folder = folders.find(({ prefix }) => prefix === "Image/")!;
    const file = folder.files[0]!;
    expect((await completeMeta(folder.dir, folder.files)).dimensions).toEqual({ "1_1.png": [64, 48] });
    const made = await getThumbnail(join(folder.dir, file.name), 480, file);

    await moveAccountFolder("before", "after");
    asked.length = 0;
    const moved = (await readTree(join(box.media, "after"))).folders.find(({ prefix }) => prefix === "Image/")!;
    expect(moved.files).toEqual([file]);
    expect(asked.filter((path) => path.endsWith(".png"))).toEqual([]);
    expect(await knownMeta(moved.dir, moved.files)).toMatchObject({ dimensions: { "1_1.png": [64, 48] }, missing: 0 });
    expect(await cachedThumbnail(join(moved.dir, file.name), 480, file)).toEqual(made);
    // The search's index is made by a search, never by a rename.
    expect(await fs.readdir(box.home)).not.toContain("captions.sqlite3");
  });
});

describe("the thumbnail cache", () => {
  it("takes over a thumbnail named the way 1.1.19 did", async () => {
    const full = join(box.media, "old", "9_1.png");
    const file = { size: 10, mtimeMs: 1000 };
    const old = createHash("sha1").update(`${full}|480|10|1000`).digest("hex");
    await put(box.home, `thumbs/${old}.webp`, "made before");
    expect(await hasThumbnail(full, 480, file)).toBe(true);
    expect((await cachedThumbnail(full, 480, file))?.toString()).toBe("made before");
  });

  it("drops what was used longest ago, and lets the warmer fill only part of it", async () => {
    await fs.rm(thumbCacheDir(), { recursive: true, force: true });
    const day = (n: number) => Date.parse("2026-01-01T00:00:00Z") + n * 86_400_000;
    const files = await Promise.all(
      Array.from({ length: 10 }, async (_, n) => ({ full: await put(box.media, `lru/${n}_1.png`, await picture(`#${n}${n}${n}`)), info: { size: n + 1, mtimeMs: day(n) } })),
    );
    // Newest first, as the warmer goes; the oldest is then looked at.
    for (const { full, info } of files.toReversed()) await getThumbnail(full, 480, info, "idle");
    const sizes = await Promise.all((await fs.readdir(thumbCacheDir())).map(async (name) => (await fs.stat(join(thumbCacheDir(), name))).size));
    await getThumbnail(files[0]!.full, 240, files[0]!.info, "now");
    const total = sizes.reduce((sum, size) => sum + size, 0);
    await pruneThumbCache(total / 2);
    const held = await Promise.all(files.map(async ({ full, info }) => (await cachedThumbnail(full, 480, info)) !== null));
    // The old pictures nobody opened went first; the newest stayed.
    expect(held.slice(-3)).toEqual([true, true, true]);
    expect(held.slice(0, 4)).toEqual([false, false, false, false]);
    expect(await cachedThumbnail(files[0]!.full, 240, files[0]!.info)).not.toBeNull();
  });

  it("has room to warm until it is nearly full", async () => {
    await saveSettings({ thumbCacheMB: 256 });
    expect(await roomToWarm()).toBe(true);
    await put(box.home, "thumbs/big.webp", Buffer.alloc(230 * 1024 * 1024));
    await pruneThumbCache();
    expect(await roomToWarm()).toBe(false);
  });
});
