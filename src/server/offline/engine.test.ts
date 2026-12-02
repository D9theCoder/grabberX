import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OFFLINE_SETTINGS, offlinePresetId } from "@/lib/offline";
import type { OfflineIndexFile, OfflineSettings } from "@/lib/offline";
import { DerivativeCache, offlineCopyKey } from "@/server/offline/cache";
import { OfflineEngine } from "@/server/offline/engine";
import type { EngineDeps } from "@/server/offline/engine";
import type { ImageResult } from "@/server/offline/images";
import type { PrepareVideoOptions, VideoResult } from "@/server/offline/videos";

let sandbox = "";
let mediaDir = "";
let cacheDir = "";
let engine: OfflineEngine | null = null;

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-engine-"));
});

afterAll(async () => {
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

interface Harness {
  engine: OfflineEngine;
  deps: EngineDeps;
  settings: OfflineSettings;
  files: OfflineIndexFile[];
  cache: DerivativeCache;
  failures: Map<string, { at: number; attempts: number }>;
  calls: { image: string[]; video: string[]; thumbs: string[] };
  state: {
    downloadActive: boolean;
    plugged: boolean;
    ffmpeg: string | null;
    clock: number;
    imageResult: (name: string) => ImageResult | null | Error;
    videoResult: (name: string, options: PrepareVideoOptions) => Promise<VideoResult> | VideoResult;
    thumbsMade: Set<string>;
  };
  add(name: string, kind?: "image" | "video", size?: number): Promise<OfflineIndexFile>;
  key(file: OfflineIndexFile): string;
}

async function harness(overrides: Partial<OfflineSettings> = {}): Promise<Harness> {
  mediaDir = await mkdtemp(join(sandbox, "media-"));
  cacheDir = await mkdtemp(join(sandbox, "cache-"));
  await mkdir(join(mediaDir, "a", "Image"), { recursive: true });
  await mkdir(join(mediaDir, "a", "Video"), { recursive: true });

  const cache = new DerivativeCache(() => cacheDir);
  const settings: OfflineSettings = { ...DEFAULT_OFFLINE_SETTINGS, enabled: true, onlyWhenPluggedIn: false, ...overrides };
  const files: OfflineIndexFile[] = [];
  // Like the real listing, this is a new array only when the library changed.
  let listing: OfflineIndexFile[] = [];
  const failures = new Map<string, { at: number; attempts: number }>();
  const calls = { image: [] as string[], video: [] as string[], thumbs: [] as string[] };
  const state: Harness["state"] = {
    downloadActive: false,
    plugged: true,
    ffmpeg: "ffmpeg.exe",
    clock: 1_000_000,
    imageResult: () => ({ kind: "file", bytes: Buffer.alloc(100, 1), ext: "avif", contentType: "image/avif", width: 10, height: 10, ssim: 1 }),
    videoResult: async (_name, options) => {
      await writeFile(options.outputPath, Buffer.alloc(200, 2));
      return { kind: "file", size: 200 };
    },
    thumbsMade: new Set(),
  };

  const h = {} as Harness;
  const deps: EngineDeps = {
    settings: async () => ({ ...settings }),
    snapshot: async () => ({ files: listing }),
    resolvePath: async (account, rel) => join(mediaDir, account, ...rel.split("/")),
    cache,
    ffmpeg: async () => state.ffmpeg,
    gpu: async () => null,
    encoderStatus: async () => ({ ffmpegAvailable: state.ffmpeg !== null, label: "test" }),
    prepareImage: async (path) => {
      const name = path.split(/[\\/]/).pop()!;
      calls.image.push(name);
      const result = state.imageResult(name);
      if (result instanceof Error) throw result;
      return result;
    },
    prepareVideo: async (options) => {
      const name = options.sourcePath.split(/[\\/]/).pop()!;
      calls.video.push(name);
      return state.videoResult(name, options);
    },
    thumbs: {
      has: async (path) => state.thumbsMade.has(path.split(/[\\/]/).pop()!),
      make: async (path) => {
        const name = path.split(/[\\/]/).pop()!;
        calls.thumbs.push(name);
        state.thumbsMade.add(name);
      },
    },
    failures: {
      load: async () => {},
      has: (key) => (failures.get(key)?.attempts ?? 0) >= 3,
      retryAt: (key) => {
        const failure = failures.get(key);
        return failure && failure.attempts < 3 ? failure.at + failure.attempts * 600_000 : 0;
      },
      record: async (key, options) => {
        failures.set(key, { at: state.clock, attempts: options?.settled ? 3 : (failures.get(key)?.attempts ?? 0) + 1 });
      },
      clear: async (key) => {
        failures.delete(key);
      },
    },
    isDownloadActive: () => state.downloadActive,
    isPluggedIn: async () => state.plugged,
    now: () => state.clock,
    cpuCount: 4,
  };
  const built = new OfflineEngine(deps);
  engine = built;
  Object.assign(h, {
    engine: built,
    deps,
    settings,
    files,
    cache,
    failures,
    calls,
    state,
    async add(name: string, kind: "image" | "video" = "image", size = 5000) {
      const folder = kind === "image" ? "Image" : "Video";
      const path = join(mediaDir, "a", folder, name);
      await writeFile(path, Buffer.alloc(size, 9));
      const when = new Date(1_700_000_000_000);
      await utimes(path, when, when);
      const info = await stat(path);
      const file: OfflineIndexFile = {
        id: `a/${folder}/${name}`,
        account: "a",
        folder,
        filename: name,
        kind,
        size: info.size,
        mtime: Math.floor(info.mtimeMs),
        v: `${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}`,
      };
      files.push(file);
      listing = [...files];
      return file;
    },
    key(file: OfflineIndexFile) {
      return offlineCopyKey(file.account, `${file.folder}/${file.filename}`, file.v, offlinePresetId(file.kind, settings.quality));
    },
  });
  return h;
}

async function until(check: () => boolean | Promise<boolean>, what = "the condition", timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const planStates = (h: Harness) => Object.fromEntries(h.engine.tracker.current.map((entry) => [entry.path, entry.state]));

beforeEach(() => {
  engine = null;
});

afterEach(async () => {
  vi.useRealTimers();
  await engine?.stop();
  engine?.dispose();
});

describe("OfflineEngine", () => {
  it("makes the copies newest first, without being asked", async () => {
    const h = await harness();
    await h.add("1_1.jpg");
    await h.add("3_1.jpg");
    await h.add("2_1.jpg");
    h.engine.start();

    await until(() => h.cache.count === 3, "three copies");
    expect(h.calls.image).toEqual(["3_1.jpg", "2_1.jpg", "1_1.jpg"]);
    await until(() => Object.values(planStates(h)).every((state) => state === "ready"));
    expect(h.cache.get(h.key(h.files[0]!))).toMatchObject({ kind: "file", ext: "avif" });
  });

  it("records a picture that needs no conversion without storing a copy of it", async () => {
    const h = await harness();
    h.state.imageResult = () => ({ kind: "pass", contentType: "image/jpeg" });
    const file = await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.cache.count === 1);
    expect(h.cache.get(h.key(file))).toMatchObject({ kind: "pass", ext: "jpeg", size: file.size });
    expect(h.cache.bytes).toBe(0);
  });

  it("keeps preparing pictures while a download runs; only the video lane waits", async () => {
    const h = await harness();
    h.state.downloadActive = true;
    await h.add("1_1.jpg");
    await h.add("2_1.mp4", "video");
    h.engine.start();

    await until(() => h.calls.image.length === 1, "the picture");
    await until(() => h.engine.pause() === "download", "the pause to be reported");
    expect(h.calls.video).toEqual([]);

    h.state.downloadActive = false;
    h.engine.wake();
    await until(() => h.calls.video.length === 1, "the video, once the download ends", 8000);
    await until(() => h.engine.pause() === null);
  }, 15_000);

  it("gives up at once on a picture the decoder rejects, and the rest are not held up", async () => {
    const h = await harness();
    const bad = await h.add("2_1.jpg");
    await h.add("1_1.jpg");
    h.state.imageResult = (name) => (name === "2_1.jpg" ? new Error("decoder said no") : { kind: "file", bytes: Buffer.alloc(50), ext: "avif", contentType: "image/avif", width: 1, height: 1, ssim: 1 });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.engine.start();

    await until(() => h.cache.count === 1, "the other picture");
    expect(h.cache.get(h.key(h.files[1]!))).toBeDefined();
    expect(h.failures.get(h.key(bad))?.attempts).toBe(3);
    await until(() => planStates(h)["Image/2_1.jpg"] === "failed");
    expect(h.calls.image.filter((name) => name === "2_1.jpg")).toHaveLength(1);
    spy.mockRestore();
  });

  it("marks a file failed after the limit, keeps it in the plan, and moves on", async () => {
    const h = await harness();
    const bad = await h.add("2_1.jpg");
    await h.add("1_1.jpg");
    h.failures.set(h.key(bad), { at: h.state.clock, attempts: 3 });
    h.engine.start();
    await until(() => h.cache.count === 1);
    expect(planStates(h)).toEqual({ "Image/2_1.jpg": "failed", "Image/1_1.jpg": "ready" });
    expect(h.calls.image).toEqual(["1_1.jpg"]);
  });

  it("does not blame a file for a system error such as a locked file", async () => {
    const h = await harness();
    const file = await h.add("1_1.jpg");
    h.state.imageResult = () => Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.engine.start();
    await until(() => h.calls.image.length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.failures.has(h.key(file))).toBe(false);
    spy.mockRestore();
  });

  it("reports videos as failed, and carries on with pictures, when there is no video converter", async () => {
    const h = await harness();
    h.state.ffmpeg = null;
    await h.add("1_1.jpg");
    await h.add("2_1.mp4", "video");
    h.engine.start();
    await until(() => planStates(h)["Image/1_1.jpg"] === "ready");
    expect(planStates(h)["Video/2_1.mp4"]).toBe("failed");
    expect(h.engine.ffmpegMissing).toBe(true);
    expect(h.calls.video).toEqual([]);
    const plan = await h.engine.getPlan(h.settings, null, null);
    expect(plan.ffmpeg).toBe(false);
  });

  it("converts videos in their own lane and stores the result as an MP4", async () => {
    const h = await harness();
    const video = await h.add("5_1.mp4", "video", 20_000);
    h.engine.start();
    await until(() => h.cache.count === 1);
    expect(h.cache.get(h.key(video))).toMatchObject({ kind: "file", ext: "mp4", size: 200 });
  });

  it("puts a video that the converter left as it is into the cache as a marker", async () => {
    const h = await harness();
    h.state.videoResult = () => ({ kind: "pass" });
    const video = await h.add("5_1.mp4", "video", 20_000);
    h.engine.start();
    await until(() => h.cache.count === 1);
    expect(h.cache.get(h.key(video))).toMatchObject({ kind: "pass", size: video.size, ext: "mp4" });
  });

  it("retries a video after an ffmpeg error, because the cause may pass", async () => {
    const h = await harness();
    const video = await h.add("5_1.mp4", "video");
    h.state.videoResult = () => ({ kind: "failed", reason: "exit 1" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    h.engine.start();
    await until(() => h.failures.get(h.key(video))?.attempts === 1);
    expect(planStates(h)["Video/5_1.mp4"]).toBe("pending");
    spy.mockRestore();
  });

  it("counts a timeout as an attempt, not as the end of the file", async () => {
    const h = await harness();
    const video = await h.add("5_1.mp4", "video");
    h.state.videoResult = () => ({ kind: "timeout" });
    h.engine.start();
    await until(() => h.failures.get(h.key(video))?.attempts === 1);
    expect(planStates(h)["Video/5_1.mp4"]).toBe("pending");
  });

  it("stops a copy in progress when the quality changes, and starts over with the new one", async () => {
    const h = await harness({ quality: "high" });
    const video = await h.add("5_1.mp4", "video");
    let release: () => void = () => {};
    let sawAbort = false;
    h.state.videoResult = (_name, options) =>
      new Promise<VideoResult>((resolve) => {
        options.signal.addEventListener("abort", () => {
          sawAbort = true;
          resolve({ kind: "aborted" });
        });
        release = () => resolve({ kind: "pass" });
      });
    h.engine.start();
    await until(() => h.calls.video.length === 1, "the first encode");

    h.settings.quality = "compact";
    h.engine.invalidate();
    await until(() => sawAbort, "the encode to be stopped");
    await until(() => h.calls.video.length === 2, "a new encode in the new quality");
    h.state.videoResult = async () => ({ kind: "pass" });
    release();
    await until(() => h.cache.count === 1);
    expect(h.cache.get(h.key(video))).toBeDefined();
    expect(offlinePresetId("video", "compact")).toBe("vid-v2-compact");
  });

  it("makes copies again in a new quality and keeps the old ones until the cache needs the room", async () => {
    const h = await harness({ quality: "high" });
    const file = await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.cache.count === 1);
    const oldKey = h.key(file);

    h.settings.quality = "balanced";
    h.engine.invalidate();
    await until(() => h.cache.count === 2, "the copy in the new quality");
    expect(h.cache.get(oldKey)).toBeDefined();
    expect(h.cache.get(h.key(file))).toBeDefined();
    expect(h.key(file)).not.toBe(oldKey);

    h.settings.quality = "high";
    h.engine.invalidate();
    await until(() => planStates(h)["Image/1_1.jpg"] === "ready");
    expect(h.calls.image).toHaveLength(2);
  });

  it("drops copies outside the plan once the cache is over its limit, oldest first", async () => {
    const h = await harness({ quality: "high" });
    h.state.imageResult = () => ({ kind: "file", bytes: Buffer.alloc(700 * 1024, 1), ext: "avif", contentType: "image/avif", width: 1, height: 1, ssim: 1 });
    const file = await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.cache.count === 1);
    const oldKey = h.key(file);

    // The engine reads the limit from the settings it is given, so a tiny limit stands in for a full disk.
    h.settings.pcCacheMB = 1;
    h.settings.quality = "balanced";
    h.engine.invalidate();
    await until(() => h.cache.get(h.key(file)) !== undefined && h.cache.get(oldKey) === undefined, "the old copy to be dropped");
  });

  it("makes nothing while switched off, keeps what it has, and picks up again when switched on", async () => {
    const h = await harness();
    await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.cache.count === 1);

    h.settings.enabled = false;
    h.engine.invalidate();
    await until(() => h.engine.tracker.current.length === 0, "the plan to empty");
    await h.add("2_1.jpg");
    h.engine.invalidate();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(h.cache.count).toBe(1);
    expect(h.calls.image).toEqual(["1_1.jpg"]);

    h.settings.enabled = true;
    h.engine.invalidate();
    await until(() => h.cache.count === 2, "the copies to come back");
    expect(h.calls.image).toEqual(["1_1.jpg", "2_1.jpg"]);
  });

  it("finds files that appear later", async () => {
    const h = await harness();
    await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.cache.count === 1);

    await h.add("9_1.jpg");
    h.engine.invalidate();
    await until(() => h.cache.count === 2, "the new file");
    expect(h.calls.image.at(-1)).toBe("9_1.jpg");
  });

  it("does not sleep through a new file when the lanes wake together while the listing is still being read", async () => {
    const h = await harness();
    await h.add("1_1.jpg");
    const read = h.deps.snapshot;
    h.deps.snapshot = async (settings) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return read(settings);
    };
    // Reading the settings takes a moment, as it does from disk, so the lanes reach the plan one after another.
    const readSettings = h.deps.settings;
    h.deps.settings = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return readSettings();
    };
    h.engine.start();
    await until(() => h.cache.count === 1);

    // Every lane wakes at once. The first to recompute clears the engine's "changed" flags; the others must not take
    // that for a finished plan, find nothing to do, and wait out their 30 s idle while the plan fills in behind them.
    await h.add("2_1.jpg");
    h.engine.invalidate();
    await until(() => h.cache.count === 2, "the new file's copy, well inside the 30 s idle wait", 3000);
  });

  it("leaves a file alone that changed on disk after it was listed", async () => {
    const h = await harness();
    const file = await h.add("1_1.jpg");
    await writeFile(join(mediaDir, "a", "Image", "1_1.jpg"), Buffer.alloc(file.size + 10, 1));
    h.engine.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(h.calls.image).toEqual([]);
    expect(h.cache.count).toBe(0);
  });

  it("makes a requested file first", async () => {
    const h = await harness();
    await h.add("3_1.jpg");
    await h.add("2_1.jpg");
    const wanted = await h.add("1_1.jpg");
    h.engine.prioritize(wanted.id);
    h.engine.start();
    await until(() => h.cache.count === 3);
    expect(h.calls.image[0]).toBe("1_1.jpg");
  });

  it("pauses both lanes on battery and says so, then continues when plugged in", async () => {
    const h = await harness({ onlyWhenPluggedIn: true });
    h.state.plugged = false;
    await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.engine.pause() === "battery", "the battery pause");
    expect(h.calls.image).toEqual([]);

    h.state.plugged = true;
    h.engine.wake();
    await until(() => h.cache.count === 1, "the copy after plugging in", 8000);
  }, 15_000);

  it("keeps the plan inside the budget", async () => {
    const h = await harness({ phoneBudgetMB: 500 });
    h.state.imageResult = () => ({ kind: "file", bytes: Buffer.alloc(100), ext: "avif", contentType: "image/avif", width: 1, height: 1, ssim: 1 });
    for (let i = 1; i <= 3; i++) await h.add(`${i}_1.jpg`);
    h.engine.start();
    await until(() => h.cache.count === 3);
    const plan = await h.engine.getPlan({ ...h.settings, phoneBudgetMB: 500 }, null, null);
    expect(plan.budgetBytes).toBe(500 * 1024 * 1024);
    expect(plan.totals).toMatchObject({ planned: 3, ready: 3, pending: 0 });
    expect(plan.totals.readyBytes).toBe(300);
  });

  it("answers a plan request with only what changed since the last one", async () => {
    const h = await harness();
    await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.cache.count === 1);
    const first = await h.engine.getPlan(h.settings, null, null);
    expect(first.full).toBe(true);
    expect(first.entries).toHaveLength(1);

    await h.add("2_1.jpg");
    h.engine.invalidate();
    await until(() => h.cache.count === 2);
    const next = await h.engine.getPlan(h.settings, first.seq, first.epoch);
    expect(next.full).toBe(false);
    expect(next.entries.map((entry) => entry.path)).toEqual(expect.arrayContaining(["Image/2_1.jpg"]));
    expect(next.epoch).toBe(first.epoch);
    expect(next.imagePreset).toBe("img-v2-high");
  });

  it("builds the thumbnails newest first, once, ahead of the phone asking", async () => {
    const h = await harness();
    await h.add("1_1.jpg");
    await h.add("2_1.jpg");
    h.engine.start();
    await until(() => h.calls.thumbs.length === 2, "two thumbnails");
    expect(h.calls.thumbs).toEqual(["2_1.jpg", "1_1.jpg"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(h.calls.thumbs).toHaveLength(2);
  });

  it("estimates the time left from how long copies have taken", async () => {
    const h = await harness();
    h.state.imageResult = () => {
      h.state.clock += 2000;
      return { kind: "file", bytes: Buffer.alloc(10), ext: "avif", contentType: "image/avif", width: 1, height: 1, ssim: 1 };
    };
    for (let i = 1; i <= 3; i++) await h.add(`${i}_1.jpg`);
    h.engine.start();
    await until(() => h.cache.count === 3);
    expect(h.engine.etaSeconds()).toBe(0);
    const status = await h.engine.status();
    expect(status).toMatchObject({ enabled: true, running: true, totals: { ready: 3, pending: 0 } });
    expect(status.estimate).toMatchObject({ imageCount: 3, readyCount: 3 });
  });

  it("stops promptly even in the middle of a long conversion", async () => {
    const h = await harness();
    await h.add("5_1.mp4", "video");
    let started = false;
    h.state.videoResult = (_name, options) =>
      new Promise<VideoResult>((resolve) => {
        started = true;
        options.signal.addEventListener("abort", () => resolve({ kind: "aborted" }));
      });
    h.engine.start();
    await until(() => started);
    const began = Date.now();
    await h.engine.stop();
    expect(Date.now() - began).toBeLessThan(2000);
    expect(h.engine.isRunning).toBe(false);
  });

  it("can be started again after it stopped", async () => {
    const h = await harness();
    await h.add("1_1.jpg");
    h.engine.start();
    await until(() => h.cache.count === 1);
    await h.engine.stop();
    await h.add("2_1.jpg");
    h.engine.start();
    h.engine.invalidate();
    await until(() => h.cache.count === 2);
  });
});
