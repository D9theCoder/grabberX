import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getOfflineEngine, stopOfflineEngine } from "@/server/offline/engine";
import { prepareImage } from "@/server/offline/images";
import { saveOfflineSettings } from "@/server/offline/settings";
import { saveSettings } from "@/server/store";

vi.mock("@/server/offline/images", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/offline/images")>()),
  prepareImage: vi.fn(async () => {
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  }),
}));

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "gather-offline-engine-"));
  const mediaRoot = join(root, "library");
  await mkdir(join(mediaRoot, "acct", "Image"), { recursive: true });
  await writeFile(join(mediaRoot, "acct", "Image", "100_1.jpg"), "not really a picture");
  await writeFile(join(mediaRoot, "acct", "archive.sqlite3"), "");
  process.env.GATHER_HOME = join(root, "home");
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  await saveSettings({ mediaRoot });
  await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(async () => {
  await stopOfflineEngine();
  delete process.env.GATHER_HOME;
  delete process.env.GATHER_MEDIA_ROOT;
  await rm(root, { recursive: true, force: true });
});

describe("OfflineEngine", () => {
  it("leaves a file alone for a while after a system error instead of trying it again at once", async () => {
    getOfflineEngine().start();
    await vi.waitFor(() => expect(prepareImage).toHaveBeenCalled(), { timeout: 5000 });
    await sleep(500);
    expect(prepareImage).toHaveBeenCalledTimes(1);
  });
});
