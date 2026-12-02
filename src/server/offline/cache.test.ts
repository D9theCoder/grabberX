import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DerivativeCache, offlineContentType, offlineCopyKey } from "@/server/offline/cache";

let sandbox = "";
let dir = "";
let cache: DerivativeCache;

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-cache-"));
});

beforeEach(async () => {
  dir = await mkdtemp(join(sandbox, "copies-"));
  cache = new DerivativeCache(() => dir);
});

afterAll(async () => {
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

describe("offlineCopyKey", () => {
  it("changes with the file version and with the preset, and is stable otherwise", () => {
    const base = offlineCopyKey("a", "Image/1.png", "v1", "img-v2-high");
    expect(offlineCopyKey("a", "Image/1.png", "v1", "img-v2-high")).toBe(base);
    expect(offlineCopyKey("a", "Image/1.png", "v2", "img-v2-high")).not.toBe(base);
    expect(offlineCopyKey("a", "Image/1.png", "v1", "img-v2-compact")).not.toBe(base);
    expect(offlineCopyKey("b", "Image/1.png", "v1", "img-v2-high")).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("offlineContentType", () => {
  it("knows the formats a copy can have", () => {
    expect(offlineContentType("avif")).toBe("image/avif");
    expect(offlineContentType("MP4")).toBe("video/mp4");
    expect(offlineContentType("exe")).toBeNull();
  });
});

describe("DerivativeCache", () => {
  it("stores a copy and reports its size", async () => {
    await cache.load();
    const copy = await cache.writeBytes("k1", "avif", Buffer.alloc(1500, 1));
    expect(copy).toMatchObject({ key: "k1", kind: "file", ext: "avif", contentType: "image/avif", size: 1500 });
    expect(cache.get("k1")?.path).toBe(join(dir, "k1.avif"));
    expect(cache.bytes).toBe(1500);
    expect(cache.count).toBe(1);
  });

  it("writes through a temporary name, so a half-written copy is never listed", async () => {
    await cache.load();
    await cache.writeBytes("k1", "webp", Buffer.alloc(10));
    expect((await readdir(dir)).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("records a file served as it is without storing a copy of it", async () => {
    await cache.load();
    const copy = await cache.recordPass("k2", 4096, "jpeg");
    expect(copy).toMatchObject({ kind: "pass", path: null, size: 4096, contentType: "image/jpeg" });
    expect(cache.bytes).toBe(0);
    expect(await readdir(dir)).toEqual(["k2.4096.jpeg.pass"]);
  });

  it("removes the .jpg copies of the first version of offline sync and keeps the current ones", async () => {
    const legacy = join(dir, `${"a".repeat(40)}.jpg`);
    await writeFile(legacy, Buffer.alloc(900));
    await writeFile(join(dir, "k9.avif"), Buffer.alloc(300));
    await cache.load();
    expect(await readdir(dir)).toEqual(["k9.avif"]);
    expect(cache.bytes).toBe(300);
    expect(cache.count).toBe(1);
  });

  it("adopts a file another program wrote at its path", async () => {
    await cache.load();
    await writeFile(cache.pathFor("k3", "mp4"), Buffer.alloc(777));
    expect(await cache.recordFile("k3", "mp4")).toMatchObject({ kind: "file", size: 777 });
    expect(cache.bytes).toBe(777);
  });

  it("replaces a copy without counting it twice", async () => {
    await cache.load();
    await cache.writeBytes("k1", "avif", Buffer.alloc(100));
    await cache.writeBytes("k1", "avif", Buffer.alloc(40));
    expect(cache.bytes).toBe(40);
    expect(cache.count).toBe(1);
  });

  it("finds every copy again after a restart, and removes the leftovers of an interrupted write", async () => {
    await cache.load();
    await cache.writeBytes("k1", "avif", Buffer.alloc(300));
    await cache.recordPass("k2", 999, "png");
    await writeFile(join(dir, "k9.mp4.123.abc.tmp.mp4"), "half");
    await writeFile(join(dir, "k8.avif.1.2.tmp"), "half");
    await writeFile(join(dir, "empty.avif"), "");
    await writeFile(join(dir, "notes.txt"), "not a copy");

    const reloaded = new DerivativeCache(() => dir);
    await reloaded.load();
    expect(reloaded.get("k1")).toMatchObject({ kind: "file", size: 300 });
    expect(reloaded.get("k2")).toMatchObject({ kind: "pass", size: 999, ext: "png" });
    expect(reloaded.get("empty")).toBeUndefined();
    expect(reloaded.bytes).toBe(300);
    expect((await readdir(dir)).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("starts empty when the folder does not exist yet", async () => {
    const missing = new DerivativeCache(() => join(dir, "nope"));
    await missing.load();
    expect(missing.count).toBe(0);
    await missing.writeBytes("k", "avif", Buffer.alloc(5));
    expect(missing.get("k")?.size).toBe(5);
  });

  it("removes one copy, files and markers alike", async () => {
    await cache.load();
    await cache.writeBytes("k1", "avif", Buffer.alloc(300));
    await cache.recordPass("k2", 10, "jpeg");
    await cache.remove("k1");
    await cache.remove("k2");
    await cache.remove("never-existed");
    expect(await readdir(dir)).toEqual([]);
    expect(cache.bytes).toBe(0);
  });

  it("tells listeners about every change", async () => {
    await cache.load();
    let calls = 0;
    const stop = cache.onChange(() => {
      calls += 1;
    });
    await cache.writeBytes("k1", "avif", Buffer.alloc(1));
    await cache.remove("k1");
    expect(calls).toBeGreaterThanOrEqual(2);
    stop();
    const before = calls;
    await cache.writeBytes("k2", "avif", Buffer.alloc(1));
    expect(calls).toBe(before);
  });

  describe("prune", () => {
    async function seed(): Promise<void> {
      await cache.load();
      for (const [key, age] of [["old", 3000], ["mid", 2000], ["new", 1000], ["kept", 4000]] as const) {
        await cache.writeBytes(key, "avif", Buffer.alloc(100));
        const when = new Date(Date.now() - age * 1000);
        await utimes(cache.pathFor(key, "avif"), when, when);
      }
      await cache.reset();
      await cache.load();
    }

    it("removes the oldest copies outside the keep set until the rest fit, and never a kept one", async () => {
      await mkdir(dir, { recursive: true });
      await seed();
      expect(cache.bytes).toBe(400);
      const removed = await cache.prune(250, new Set(["kept"]));
      expect(removed).toBe(2);
      expect(cache.get("old")).toBeUndefined();
      expect(cache.get("mid")).toBeUndefined();
      expect(cache.get("new")).toBeDefined();
      expect(cache.get("kept")).toBeDefined();
      expect(cache.bytes).toBe(200);
    });

    it("leaves everything alone when it already fits", async () => {
      await seed();
      expect(await cache.prune(10_000, new Set())).toBe(0);
      expect(cache.count).toBe(4);
    });

    it("drops markers outside the keep set whatever the limit, since they cost nothing to remake", async () => {
      await cache.load();
      await cache.recordPass("p1", 5, "jpeg");
      await cache.recordPass("p2", 5, "jpeg");
      await cache.prune(1_000_000, new Set(["p2"]));
      expect(cache.get("p1")).toBeUndefined();
      expect(cache.get("p2")).toBeDefined();
    });

    it("clears everything for a switched-off feature", async () => {
      await seed();
      await cache.clear();
      expect(cache.count).toBe(0);
      expect(await readdir(dir)).toEqual([]);
    });
  });
});
