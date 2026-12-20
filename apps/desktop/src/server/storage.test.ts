import { stat } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { PC_CLEARABLE, pcItem } from "@grabberx/shared/lib/storage";
import type { PcStorageId } from "@grabberx/shared/lib/storage";
import { getDriveSettings } from "@/server/drive/settings";
import { getDerivativeCache, offlineCopyKey } from "@/server/offline/cache";
import { getOfflineSettings } from "@/server/offline/settings";
import { getCacheSettings } from "@/server/smooth/cache";
import { clearStorage, pcStorage, setStorageLimit, storageOverview } from "@/server/storage";
import { getSettings, saveSettings } from "@/server/store";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
const KEY = `${"a".repeat(40)}-60000`;
const exists = (root: string, path: string) => stat(join(root, path)).then(() => true, () => false);

beforeEach(async () => {
  await saveSettings({ mediaRoot: box.media });
  await put(box.media, "acct/Image/100_1.jpg", Buffer.alloc(50));
  await put(box.media, "acct/archive.sqlite3", "ledger");
  await put(box.home, "thumbs/one.webp", Buffer.alloc(100));
  await put(box.home, "offline-thumbs/one.webp", Buffer.alloc(200));
  await put(box.home, "drive-cache/chunks/one_0.bin", Buffer.alloc(300));
  await put(box.home, `smooth-cache/${KEY}.mp4`, Buffer.alloc(400));
  const meta = { account: "acct", path: "Image/100_1.jpg", version: "1", base: "a".repeat(40), fps: 60, madeWith: "x", createdAt: Date.now(), watchedAt: Date.now() };
  await put(box.home, `smooth-cache/${KEY}.json`, JSON.stringify(meta));
  await getDerivativeCache().writeBytes(offlineCopyKey("acct", "Image/100_1.jpg", "1", "x"), "jpeg", Buffer.alloc(500));
  await put(box.home, "drive-key.json", "key");
  await put(box.home, "runs/one.json", "{}");
});

describe("what the PC stores", () => {
  it("gives each item its own size, and counts nothing of the library", async () => {
    const storage = await pcStorage();
    const bytes = Object.fromEntries(storage.items.map((item) => [item.id, item.bytes]));
    expect(bytes).toMatchObject({ thumbs: 100, phoneThumbs: 200, driveCache: 300, driveKept: 0, phoneCopies: 500, aiEngine: 0 });
    expect(bytes.smooth).toBeGreaterThan(400);
    expect(bytes.appData).toBeGreaterThan(0);
    expect(bytes.appData).toBeLessThan(50_000);
    expect(storage.freeBytes).toBeGreaterThan(0);
    expect((await storageOverview()).accounts).toMatchObject([{ folder: "acct", images: { files: 1, bytes: 50 } }]);
  });

  it.each(PC_CLEARABLE)("clears %s and nothing else", async (id) => {
    const before = await pcStorage();
    await clearStorage(id);
    for (const item of (await pcStorage()).items) {
      if (item.id === id) expect(item.bytes).toBe(0);
      else if (item.id !== "appData") expect([item.id, item.bytes]).toEqual([item.id, pcItem(before, item.id as PcStorageId)!.bytes]);
    }
    for (const path of ["acct/Image/100_1.jpg", "acct/archive.sqlite3"]) expect(await exists(box.media, path)).toBe(true);
    for (const path of ["drive-key.json", "runs/one.json", "settings.json"]) expect(await exists(box.home, path)).toBe(true);
  });
});

describe("limits", () => {
  it("are saved where each always was, and apply at once", async () => {
    await setStorageLimit("phoneCopies", 3072);
    await setStorageLimit("driveCache", 5120);
    await setStorageLimit("thumbs", 2048);
    await setStorageLimit("smooth", 1536);
    expect((await getOfflineSettings()).pcCacheMB).toBe(3072);
    expect((await getDriveSettings()).cacheLimitMB).toBe(5120);
    expect((await getSettings()).thumbCacheMB).toBe(2048);
    expect(await getCacheSettings()).toMatchObject({ limitGB: 1.5, days: 7 });
    expect((await pcStorage()).items.filter((item) => item.limitMB).map((item) => item.limitMB)).toEqual([3072, 5120, 2048, 1536]);
  });

  it("outside the allowed sizes are refused", async () => {
    await expect(setStorageLimit("thumbs", 1)).rejects.toThrow("Use 256 MB to 20 GB.");
    await expect(setStorageLimit("smooth", 1.5)).rejects.toThrow();
  });
});
