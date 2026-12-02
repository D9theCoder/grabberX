import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetMediaIndexMemory } from "@/server/media-index";
import { getDerivativeCache } from "@/server/offline/cache";
import { defaultEngineDeps, getOfflineEngine, OfflineEngine, resetOfflineEngine, startOfflineEngine } from "@/server/offline/engine";
import { resetOfflineFailures } from "@/server/offline/failures";
import { resetOfflineIndexCache } from "@/server/offline/index";
import { saveOfflineSettings } from "@/server/offline/settings";
import { folderChanged } from "@/server/warm-signal";

// These use the real listing, the real cache folder and real pictures. What they prove is that a file added while the PC
// sits idle gets a copy by itself, with no test calling `invalidate()` for the engine.
let sandbox = "";
let mediaRoot = "";
let standalone: OfflineEngine | null = null;

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-engine-live-"));
});

beforeEach(async () => {
  await resetOfflineEngine();
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "home-"));
  mediaRoot = await mkdtemp(join(sandbox, "media-"));
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  resetMediaIndexMemory();
  resetOfflineIndexCache();
  resetOfflineFailures();
  getDerivativeCache().reset();

  await mkdir(join(mediaRoot, "acct_a", "Image"), { recursive: true });
  await writeFile(join(mediaRoot, "acct_a", "archive.sqlite3"), "");
  await picture("acct_a", "Image/1800000001_1.png", "#226688");
  await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
});

afterEach(async () => {
  await standalone?.stop();
  standalone?.dispose();
  standalone = null;
  await resetOfflineEngine();
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  delete process.env.GATHER_MEDIA_ROOT;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

async function picture(account: string, relPath: string, color: string): Promise<void> {
  const path = join(mediaRoot, account, ...relPath.split("/"));
  await mkdir(join(path, ".."), { recursive: true });
  await sharp({ create: { width: 320, height: 200, channels: 3, background: color } }).png().toFile(path);
}

async function until(check: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const readyPaths = (engine: OfflineEngine) =>
  engine.tracker.current.filter((entry) => entry.state === "ready").map((entry) => entry.path).sort();

describe("the engine notices files without being told by a test", { timeout: 30_000 }, () => {
  it("makes a copy of a file that arrives after a download, on the folder signal a finished run sends", async () => {
    startOfflineEngine();
    const engine = getOfflineEngine();
    await until(() => readyPaths(engine).length === 1, "the first picture");

    await picture("acct_a", "Image/1900000001_1.png", "#884422");
    folderChanged(join(mediaRoot, "acct_a"));

    // The engine's own wait is 30 s, so finishing well inside that means the signal did the work, not the fallback.
    await until(() => readyPaths(engine).includes("Image/1900000001_1.png"), "the new picture to be ready", 8_000);
    expect(readyPaths(engine)).toEqual(["Image/1800000001_1.png", "Image/1900000001_1.png"]);
    expect(engine.tracker.current[0]?.path).toBe("Image/1900000001_1.png");
  });

  it("makes a copy of a file that arrives with no signal at all, by looking again when idle", async () => {
    standalone = new OfflineEngine(defaultEngineDeps({ idleMs: 40 }));
    standalone.start();
    await until(() => readyPaths(standalone!).length === 1, "the first picture");

    // Nothing but the new file: no folder signal, no invalidate, no settings change.
    await picture("acct_a", "Image/1900000001_1.png", "#884422");

    await until(() => readyPaths(standalone!).includes("Image/1900000001_1.png"), "the new picture to be ready");
  });

  it("also finds a file in a year folder created after the engine started", async () => {
    standalone = new OfflineEngine(defaultEngineDeps({ idleMs: 40 }));
    standalone.start();
    await until(() => readyPaths(standalone!).length === 1, "the first picture");

    await picture("acct_a", "Image/2026/2000000001_1.png", "#118844");

    await until(() => readyPaths(standalone!).includes("Image/2026/2000000001_1.png"), "the picture in the new folder");
  });

  it("drops the copy of a file that was deleted from the library", async () => {
    standalone = new OfflineEngine(defaultEngineDeps({ idleMs: 40 }));
    standalone.start();
    await until(() => readyPaths(standalone!).length === 1, "the first picture");

    await rm(join(mediaRoot, "acct_a", "Image", "1800000001_1.png"));

    await until(() => standalone!.tracker.current.length === 0, "the plan to forget the file");
  });
});
