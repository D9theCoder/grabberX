import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { askedToKeep, getOfflineEngine, stopOfflineEngine } from "@/server/offline/engine";
import { prepareImage } from "@/server/offline/images";
import { saveOfflineSettings } from "@/server/offline/settings";
import { saveSettings } from "@/server/store";
import { put, until, fileSandbox } from "@/test/kit";

vi.mock("@/server/offline/images", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/offline/images")>()),
  prepareImage: vi.fn(async () => {
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  }),
}));

const box = fileSandbox();

beforeAll(async () => {
  await put(box.media, "acct/Image/100_1.jpg", "not really a picture");
  await put(box.media, "acct/archive.sqlite3", "");
  await saveSettings({ mediaRoot: box.media });
  await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// Runs before the sandbox removes the folders.
afterAll(() => stopOfflineEngine());

describe("OfflineEngine", () => {
  it("leaves a file alone for a while after a system error instead of trying it again at once", async () => {
    getOfflineEngine().start();
    await until(() => vi.mocked(prepareImage).mock.calls.length);
    await sleep(500);
    expect(prepareImage).toHaveBeenCalledTimes(1);
  });

  it("tells a phone how long the PC waits before trying a failed copy again", async () => {
    const file = { id: "acct/Image/100_1.jpg", account: "acct", folder: "Image", filename: "100_1.jpg", kind: "image" as const, v: "1" };
    expect(getOfflineEngine().retryDelay(file, "balanced")).toBeGreaterThan(60_000);
    expect(getOfflineEngine().retryDelay({ ...file, id: "acct/Image/other.jpg", filename: "other.jpg" }, "balanced")).toBe(0);
  });
});

describe("askedToKeep", () => {
  const MB = 1024 * 1024;
  const sizes: Record<string, number> = { plan1: 40 * MB, plan2: 30 * MB, new1: 20 * MB, new2: 20 * MB, old1: 5 * MB };
  const bytesOf = (key: string) => sizes[key] ?? 0;

  it("keeps the newest asked copies only in the room the plan leaves", () => {
    const asked = new Map([
      ["old1", 1],
      ["new1", 3],
      ["new2", 2],
    ]);
    expect(askedToKeep(asked, new Set(["plan1", "plan2"]), bytesOf, 100 * MB)).toEqual(["new1", "old1"]);
  });

  it("keeps none once the plan alone fills the cache", () => {
    expect(askedToKeep(new Map([["new1", 1]]), new Set(["plan1", "plan2"]), bytesOf, 60 * MB)).toEqual([]);
  });
});
