import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getOfflineEngine, stopOfflineEngine } from "@/server/offline/engine";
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
});
