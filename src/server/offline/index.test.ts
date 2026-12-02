import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { createPairingToken, resetPairingState } from "@/server/mobile/pairing";
import { revokeAllDevices } from "@/server/mobile/devices";
import { completeMeta, recordDuration, resetMediaIndexMemory } from "@/server/media-index";
import { offlineCopyKey, getDerivativeCache } from "@/server/offline/cache";
import { getOfflineEngine, resetOfflineEngine } from "@/server/offline/engine";
import { recordOfflineFailure, resetOfflineFailures } from "@/server/offline/failures";
import { invalidateOfflineIndex, resetOfflineIndexCache } from "@/server/offline/index";
import { saveOfflineSettings } from "@/server/offline/settings";
import { resetFfmpegCache } from "@/server/video-poster";
import type { OfflineIndexResponse, OfflinePlanResponse } from "@/lib/offline";

let sandbox = "";
let mediaRoot = "";
let upstream: Server;
let gateway: GatewayHandle;
let hooksModule: typeof import("@/server/mobile/hooks");

const IMAGE_PATH = "Image/2025/1800000001_1.png";
const VIDEO_PATH = "Video/1800000002_1.mp4";

/** A photo-like picture: large as a PNG, small as an AVIF, so the engine has a reason to convert it. */
async function photo(path: string, width: number, height: number): Promise<void> {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const grain = ((x * 7919 + y * 104729) % 13) - 6;
      data[i] = Math.max(0, Math.min(255, 60 + (x / width) * 150 + grain));
      data[i + 1] = Math.max(0, Math.min(255, 90 + (y / height) * 120 + grain));
      data[i + 2] = Math.max(0, Math.min(255, 140 + Math.sin(x / 90) * 40 + Math.cos(y / 70) * 30 + grain));
    }
  }
  await sharp(data, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 3 }).toFile(path);
}

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-offline-index-"));
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "boot-home-"));
  mediaRoot = await mkdtemp(join(sandbox, "media-"));
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  hooksModule = await import("@/server/mobile/hooks");
});

beforeEach(async () => {
  await resetOfflineEngine();
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "home-"));
  mediaRoot = await mkdtemp(join(sandbox, "media-run-"));
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  resetMediaIndexMemory();
  resetOfflineIndexCache();
  resetOfflineFailures();
  getDerivativeCache().reset();
  resetFfmpegCache();

  // Seed two accounts: acct_a (year-grouped images + video) and acct_b (flat image).
  const imgDirA = join(mediaRoot, "acct_a", "Image", "2025");
  const vidDirA = join(mediaRoot, "acct_a", "Video");
  const dirB = join(mediaRoot, "acct_b");
  await mkdir(imgDirA, { recursive: true });
  await mkdir(vidDirA, { recursive: true });
  await mkdir(dirB, { recursive: true });
  await writeFile(join(mediaRoot, "acct_a", "archive.sqlite3"), "");
  await writeFile(join(mediaRoot, "acct_b", "archive.sqlite3"), "");

  const img1 = join(imgDirA, "1800000001_1.png");
  const img2 = join(dirB, "1900000001_1.png");
  const vid1 = join(vidDirA, "1800000002_1.mp4");
  await sharp({ create: { width: 640, height: 320, channels: 3, background: "#226688" } })
    .png()
    .toFile(img1);
  await sharp({ create: { width: 400, height: 400, channels: 3, background: "#884422" } })
    .png()
    .toFile(img2);
  await writeFile(vid1, Buffer.alloc(1024, 3));

  const img1Info = await stat(img1);
  await completeMeta(imgDirA, [
    { name: "1800000001_1.png", size: img1Info.size, mtimeMs: img1Info.mtimeMs, kind: "image" },
  ]);
  const vid1Info = await stat(vid1);
  await recordDuration(
    vidDirA,
    { name: "1800000002_1.mp4", size: vid1Info.size, mtimeMs: vid1Info.mtimeMs, kind: "video" },
    12.4,
  );

  upstream = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<p>ok</p>");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  gateway = await startGateway({
    port: 0,
    host: "127.0.0.1",
    upstreamPort: (upstream.address() as AddressInfo).port,
    ...hooksModule.createMobileHooks(),
  });
});

afterEach(async () => {
  await resetOfflineEngine();
  delete process.env.GATHER_FFMPEG;
  resetFfmpegCache();
  resetPairingState();
  await revokeAllDevices();
  await gateway.close();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  delete process.env.GATHER_MEDIA_ROOT;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

const url = (path: string) => `http://127.0.0.1:${gateway.port}${path}`;

async function pairPhone(): Promise<string> {
  const { token } = createPairingToken();
  const res = await fetch(url("/m/api/pair"), {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "Android Chrome" },
    body: JSON.stringify({ token }),
  });
  expect(res.status).toBe(200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
}

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 15_000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

async function planOf(cookie: string, query = ""): Promise<OfflinePlanResponse> {
  const res = await fetch(url(`/m/api/offline/plan${query}`), { headers: { cookie } });
  expect(res.status).toBe(200);
  return (await res.json()) as OfflinePlanResponse;
}

async function indexOf(cookie: string): Promise<OfflineIndexResponse> {
  const res = await fetch(url("/m/api/offline/index"), { headers: { cookie } });
  expect(res.status).toBe(200);
  return (await res.json()) as OfflineIndexResponse;
}

const fileUrl = (account: string, path: string, v?: string) =>
  `/m/api/offline/file?account=${account}&path=${encodeURIComponent(path)}${v ? `&v=${encodeURIComponent(v)}` : ""}`;

describe("offline index & thumb endpoints via gateway", () => {
  it("requires a session (401) and respects enabled=false default", async () => {
    expect((await fetch(url("/m/api/offline/index"))).status).toBe(401);
    expect((await fetch(url("/m/api/offline/thumb?account=acct_a&path=Image/2025/1800000001_1.png"))).status).toBe(401);

    const cookie = await pairPhone();
    const res = await fetch(url("/m/api/offline/index"), { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = (await res.json()) as OfflineIndexResponse;
    expect(data.enabled).toBe(false);
    expect(data.accounts).toEqual([]);
    expect(data.files).toEqual([]);

    const thumbDenied = await fetch(
      url("/m/api/offline/thumb?account=acct_a&path=Image/2025/1800000001_1.png"),
      { headers: { cookie } },
    );
    expect(thumbDenied.status).toBe(403);
  });

  it("returns expected shape with cached dimensions/durations, supports ETag 304 and incremental ?since sync", async () => {
    await saveOfflineSettings({ enabled: true, accounts: "all", includeImages: true, includeVideos: true });
    invalidateOfflineIndex();
    const cookie = await pairPhone();

    const first = await fetch(url("/m/api/offline/index"), { headers: { cookie } });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    const body = (await first.json()) as OfflineIndexResponse;
    expect(body.enabled).toBe(true);
    expect(body.incremental).toBe(false);
    expect(body.accounts.map((a) => a.folder)).toEqual(["acct_a", "acct_b"]);
    expect(body.totalFiles).toBe(3);

    const imgFile = body.files.find((f) => f.filename === "1800000001_1.png");
    expect(imgFile).toMatchObject({
      id: "acct_a/Image/2025/1800000001_1.png",
      account: "acct_a",
      folder: "Image/2025",
      kind: "image",
      width: 640,
      height: 320,
    });
    const vidFile = body.files.find((f) => f.filename === "1800000002_1.mp4");
    expect(vidFile).toMatchObject({
      id: "acct_a/Video/1800000002_1.mp4",
      account: "acct_a",
      folder: "Video",
      kind: "video",
      duration: 12.4,
    });

    const notMod = await fetch(url("/m/api/offline/index"), {
      headers: { cookie, "if-none-match": etag! },
    });
    expect(notMod.status).toBe(304);

    const added = join(mediaRoot, "acct_a", "Image", "2025", "1800000009_1.png");
    await sharp({ create: { width: 200, height: 100, channels: 3, background: "#00aa00" } })
      .png()
      .toFile(added);
    await unlink(join(mediaRoot, "acct_b", "1900000001_1.png"));
    invalidateOfflineIndex();

    const deltaRes = await fetch(url(`/m/api/offline/index?since=${encodeURIComponent(body.version)}`), {
      headers: { cookie },
    });
    expect(deltaRes.status).toBe(200);
    const delta = (await deltaRes.json()) as OfflineIndexResponse;
    expect(delta.incremental).toBe(true);
    expect(delta.version).not.toBe(body.version);
    expect(delta.files.map((f) => f.id)).toEqual(["acct_a/Image/2025/1800000009_1.png"]);
    expect(delta.removed).toEqual(["acct_b/1900000001_1.png"]);
    expect(delta.totalFiles).toBe(3);
  });

  it("does not carry copy state: the listing only says what exists, the plan says what is ready", async () => {
    await saveOfflineSettings({ enabled: true });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    const body = await indexOf(cookie);
    expect(body.files.length).toBe(3);
    for (const file of body.files) expect(file).not.toHaveProperty("offline");
    expect(body).not.toHaveProperty("phoneBudgetBytes");
  });

  it("filters index and thumb routes by included accounts and media kinds", async () => {
    await saveOfflineSettings({
      enabled: true,
      accounts: ["acct_a"],
      includeImages: true,
      includeVideos: false,
    });
    invalidateOfflineIndex();
    const cookie = await pairPhone();

    const res = await fetch(url("/m/api/offline/index"), { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as OfflineIndexResponse;
    expect(body.accounts.map((a) => a.folder)).toEqual(["acct_a"]);
    expect(body.files.map((f) => f.id)).toEqual(["acct_a/Image/2025/1800000001_1.png"]);

    const file = body.files[0]!;
    const thumbPath = `/m/api/offline/thumb?account=acct_a&path=${encodeURIComponent("Image/2025/1800000001_1.png")}&v=${file.v}`;
    const thumbRes = await fetch(url(thumbPath), { headers: { cookie } });
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get("content-type")).toBe("image/webp");
    expect(thumbRes.headers.get("cache-control")).toContain("immutable");
    const buf = Buffer.from(await thumbRes.arrayBuffer());
    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe("webp");
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(320);

    const thumb304 = await fetch(url(thumbPath), {
      headers: { cookie, "if-none-match": thumbRes.headers.get("etag")! },
    });
    expect(thumb304.status).toBe(304);

    expect(
      (await fetch(url("/m/api/offline/thumb?account=acct_b&path=1900000001_1.png"), { headers: { cookie } })).status,
    ).toBe(403);
    expect(
      (await fetch(url("/m/api/offline/thumb?account=acct_a&path=Video/1800000002_1.mp4"), { headers: { cookie } })).status,
    ).toBe(403);
  });
});

describe("offline plan endpoint", () => {
  it("requires a session and says nothing is planned while the feature is off", async () => {
    expect((await fetch(url("/m/api/offline/plan"))).status).toBe(401);
    const cookie = await pairPhone();
    const plan = await planOf(cookie);
    expect(plan).toMatchObject({ ok: true, enabled: false, entries: [], totals: { planned: 0 } });
  });

  it("lists what the phone should keep, newest first, and reports each copy as the PC makes it", async () => {
    await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();

    const before = await planOf(cookie);
    expect(before).toMatchObject({
      enabled: true,
      full: true,
      imagePreset: "img-v2-high",
      totals: { planned: 2, ready: 0, pending: 2, failed: 0 },
    });
    expect(before.videoPreset).toBeUndefined();
    expect(before.entries.map((entry) => entry.path)).toEqual(["1900000001_1.png", IMAGE_PATH]);
    expect(before.entries.every((entry) => entry.state === "pending")).toBe(true);
    expect(before.budgetBytes).toBe(2000 * 1024 * 1024);
    expect(before.epoch).toMatch(/\S+/);

    getOfflineEngine().start();
    expect(await until(async () => (await planOf(cookie)).totals.ready === 2)).toBe(true);

    const ready = await planOf(cookie);
    expect(ready.entries.map((entry) => entry.state)).toEqual(["ready", "ready"]);
    expect(ready.entries.every((entry) => entry.bytes > 0)).toBe(true);
    expect(ready.totals.readyBytes).toBe(ready.entries.reduce((sum, entry) => sum + entry.bytes, 0));
  });

  it("answers a later request with only what changed, and a whole plan to a phone that saw another PC session", async () => {
    await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    getOfflineEngine().start();
    expect(await until(async () => (await planOf(cookie)).totals.ready === 2)).toBe(true);
    const full = await planOf(cookie);

    const same = await planOf(cookie, `?since=${full.seq}&epoch=${encodeURIComponent(full.epoch)}`);
    expect(same).toMatchObject({ full: false, entries: [], removed: [], seq: full.seq });

    await photo(join(mediaRoot, "acct_b", "2000000001_1.png"), 300, 200);
    invalidateOfflineIndex();
    getOfflineEngine().invalidate();
    expect(
      await until(async () => (await planOf(cookie, `?since=${full.seq}&epoch=${encodeURIComponent(full.epoch)}`)).entries.length > 0),
    ).toBe(true);
    const delta = await planOf(cookie, `?since=${full.seq}&epoch=${encodeURIComponent(full.epoch)}`);
    expect(delta.full).toBe(false);
    expect(delta.entries.map((entry) => entry.path)).toContain("2000000001_1.png");

    const other = await planOf(cookie, `?since=${full.seq}&epoch=some-other-pc`);
    expect(other.full).toBe(true);
    expect(other.entries).toHaveLength(3);
    const garbage = await planOf(cookie, "?since=not-a-number&epoch=x");
    expect(garbage.full).toBe(true);
  });

  it("leaves videos out of the plan when they are not included, and flags a PC that cannot convert them", async () => {
    process.env.GATHER_FFMPEG = join(sandbox, "no-such-ffmpeg.exe");
    resetFfmpegCache();
    await saveOfflineSettings({ enabled: true, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    getOfflineEngine().start();
    expect(await until(async () => (await planOf(cookie)).ffmpeg === false)).toBe(true);
    const plan = await planOf(cookie);
    const video = plan.entries.find((entry) => entry.kind === "video");
    expect(video?.state).toBe("failed");
    expect(plan.videoPreset).toBe("vid-v2-high");
  });
});

describe("offline copy endpoint", () => {
  it("refuses a phone without a session, a disabled feature, and anything outside the selection", async () => {
    const older = join(mediaRoot, "acct_a", "Image", "2025", "1700000000_1.png");
    await sharp({ create: { width: 300, height: 300, channels: 3, background: "#3333aa" } }).png().toFile(older);

    expect((await fetch(url(fileUrl("acct_a", IMAGE_PATH)))).status).toBe(401);
    const cookie = await pairPhone();
    expect((await fetch(url(fileUrl("acct_a", IMAGE_PATH)), { headers: { cookie } })).status).toBe(403);

    await saveOfflineSettings({
      enabled: true,
      accounts: ["acct_a"],
      includeImages: true,
      includeVideos: false,
      selection: "newest",
      newestCount: 1,
      onlyWhenPluggedIn: false,
    });
    invalidateOfflineIndex();

    expect((await fetch(url(fileUrl("acct_b", "1900000001_1.png")), { headers: { cookie } })).status).toBe(403);
    expect((await fetch(url(fileUrl("acct_a", "Image/2025/1700000000_1.png")), { headers: { cookie } })).status).toBe(403);
    expect((await fetch(url(fileUrl("acct_a", VIDEO_PATH)), { headers: { cookie } })).status).toBe(403);
    expect((await fetch(url(fileUrl("acct_a", "Image/2025/missing.png")), { headers: { cookie } })).status).toBe(404);
  });

  it("answers 202 for a copy the PC has not made, and asks the engine to make it next", async () => {
    await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    const prioritize = vi.spyOn(getOfflineEngine(), "prioritize");

    const res = await fetch(url(fileUrl("acct_a", IMAGE_PATH)), { headers: { cookie } });
    expect(res.status).toBe(202);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(await res.json()).toMatchObject({ preparing: true });
    expect(prioritize).toHaveBeenCalledWith(`acct_a/${IMAGE_PATH}`);
    prioritize.mockRestore();
  });

  it("serves a small picture as the original and supports 304, HEAD and Range", async () => {
    await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    const entry = (await indexOf(cookie)).files.find((file) => file.filename === "1800000001_1.png")!;
    const target = fileUrl("acct_a", IMAGE_PATH, entry.v);
    getOfflineEngine().start();
    expect(await until(async () => (await fetch(url(target), { headers: { cookie } })).status === 200)).toBe(true);

    const original = await readFile(join(mediaRoot, "acct_a", ...IMAGE_PATH.split("/")));
    const res = await fetch(url(target), { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(res.headers.get("etag")).toBe(`"${entry.v}-img-v2-high"`);
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(original)).toBe(true);

    const head = await fetch(url(target), { method: "HEAD", headers: { cookie } });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(original.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    expect((await fetch(url(target), { headers: { cookie, "if-none-match": res.headers.get("etag")! } })).status).toBe(304);

    const partial = await fetch(url(target), { headers: { cookie, range: "bytes=0-31" } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 0-31/${original.length}`);
    expect(Buffer.from(await partial.arrayBuffer()).equals(original.subarray(0, 32))).toBe(true);
    expect((await fetch(url(target), { headers: { cookie, range: "bytes=9999999-" } })).status).toBe(416);
  });

  it("converts a large picture into a much smaller AVIF that the phone can ask for in ranges", async () => {
    const big = join(mediaRoot, "acct_b", "2100000001_1.png");
    await photo(big, 1600, 1000);
    const originalSize = (await stat(big)).size;
    await saveOfflineSettings({ enabled: true, accounts: ["acct_b"], includeVideos: false, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    const entry = (await indexOf(cookie)).files.find((file) => file.filename === "2100000001_1.png")!;
    const target = fileUrl("acct_b", "2100000001_1.png", entry.v);
    getOfflineEngine().start();
    expect(await until(async () => (await fetch(url(target), { headers: { cookie } })).status === 200, 30_000)).toBe(true);

    const res = await fetch(url(target), { headers: { cookie } });
    expect(res.headers.get("content-type")).toBe("image/avif");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBeLessThan(originalSize * 0.85);
    expect(Number(res.headers.get("content-length"))).toBe(body.length);
    const meta = await sharp(body).metadata();
    expect([meta.width, meta.height]).toEqual([1600, 1000]);

    const partial = await fetch(url(target), { headers: { cookie, range: "bytes=10-99" } });
    expect(partial.status).toBe(206);
    expect(Buffer.from(await partial.arrayBuffer()).equals(body.subarray(10, 100))).toBe(true);

    const plan = await planOf(cookie);
    const planned = plan.entries.find((candidate) => candidate.path === "2100000001_1.png");
    expect(planned).toMatchObject({ state: "ready", bytes: body.length });
  });

  it("answers 422 for a file the PC gave up on, and 501 for a video when it has no converter", async () => {
    process.env.GATHER_FFMPEG = join(sandbox, "no-such-ffmpeg.exe");
    resetFfmpegCache();
    await saveOfflineSettings({ enabled: true, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    const files = (await indexOf(cookie)).files;
    const image = files.find((file) => file.filename === "1800000001_1.png")!;
    const video = files.find((file) => file.filename === "1800000002_1.mp4")!;

    for (let attempt = 0; attempt < 3; attempt++) {
      await recordOfflineFailure(offlineCopyKey("acct_a", IMAGE_PATH, image.v, "img-v2-high"));
    }
    const refused = await fetch(url(fileUrl("acct_a", IMAGE_PATH, image.v)), { headers: { cookie } });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ unavailable: true });

    const noConverter = await fetch(url(fileUrl("acct_a", VIDEO_PATH, video.v)), { headers: { cookie } });
    expect(noConverter.status).toBe(501);
    expect(await noConverter.json()).toMatchObject({ unavailable: true });
  });

  it("keeps a copy for a new version of the file apart from the old one", async () => {
    await saveOfflineSettings({ enabled: true, includeVideos: false, onlyWhenPluggedIn: false });
    invalidateOfflineIndex();
    const cookie = await pairPhone();
    const first = (await indexOf(cookie)).files.find((file) => file.filename === "1800000001_1.png")!;
    getOfflineEngine().start();
    expect(await until(async () => (await fetch(url(fileUrl("acct_a", IMAGE_PATH, first.v)), { headers: { cookie } })).status === 200)).toBe(true);

    await photo(join(mediaRoot, "acct_a", ...IMAGE_PATH.split("/")), 200, 100);
    invalidateOfflineIndex();
    getOfflineEngine().invalidate();
    const second = (await indexOf(cookie)).files.find((file) => file.filename === "1800000001_1.png")!;
    expect(second.v).not.toBe(first.v);
    const target = fileUrl("acct_a", IMAGE_PATH, second.v);
    expect(await until(async () => (await fetch(url(target), { headers: { cookie } })).status === 200)).toBe(true);
    const res = await fetch(url(target), { headers: { cookie } });
    expect(res.headers.get("etag")).toBe(`"${second.v}-img-v2-high"`);
    expect(res.headers.get("etag")).not.toBe(`"${first.v}-img-v2-high"`);
    const plan = await planOf(cookie);
    expect(plan.entries.find((entry) => entry.path === IMAGE_PATH)).toMatchObject({ v: second.v, state: "ready" });
  });
});
