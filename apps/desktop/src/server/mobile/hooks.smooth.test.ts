// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { devRoot } from "@/server/dev-root";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { createPairingToken, resetPairingState } from "@/server/mobile/pairing";
import { revokeAllDevices } from "@/server/mobile/devices";
import { smoothToolsDir } from "@/server/smooth/stream";

vi.mock("server-only", () => ({}));

/** A phone asking the PC to smooth a video. */

const bundled = join(devRoot(), "build", "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
// The app's own order from source: the fetched ffmpeg, else the one on PATH.
const ffmpeg = existsSync(bundled) ? bundled : "ffmpeg";
// The tests that run open-svpflow are skipped where it or ffmpeg is missing, as in CI.
const ready = smoothToolsDir() !== null && spawnSync(ffmpeg, ["-version"]).status === 0;

const ASK = { account: "smooth_acct", path: "Video/1_1.mp4", method: "search", target: "60", match: "1", screen: "120" };
const query = (patch: Record<string, string> = {}) => new URLSearchParams({ ...ASK, ...patch }).toString();

let sandbox = "";
let gateway: GatewayHandle;
let cookie = "";

const url = (path: string) => `http://127.0.0.1:${gateway.port}${path}`;
const get = (path: string) => fetch(url(path), { headers: { cookie } });
const make = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(url("/m/api/smooth/make"), { method: "POST", headers: { "content-type": "application/json", cookie, ...headers }, body: JSON.stringify(body) });

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-smooth-phone-"));
  process.env.GATHER_HOME = join(sandbox, "home");
  process.env.GATHER_MEDIA_ROOT = join(sandbox, "media");
  const videos = join(process.env.GATHER_MEDIA_ROOT, ASK.account, "Video");
  await mkdir(videos, { recursive: true });
  if (ready) {
    spawnSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-f", "lavfi", "-i", "sine", "-t", "2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", join(videos, "1_1.mp4")]);
  }
  const { createMobileHooks } = await import("@/server/mobile/hooks");
  gateway = await startGateway({ port: 0, host: "127.0.0.1", upstreamPort: 1, ...createMobileHooks() });
  const { token } = createPairingToken();
  const paired = await fetch(url("/m/api/pair"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  cookie = (paired.headers.get("set-cookie") ?? "").split(";")[0]!;
});

afterAll(async () => {
  resetPairingState();
  await revokeAllDevices();
  await gateway.close();
  delete process.env.GATHER_HOME;
  delete process.env.GATHER_MEDIA_ROOT;
  await rm(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("smooth motion for a phone", () => {
  it("answers only a paired phone, from this app's own page, with a request it can read", async () => {
    const signedIn = cookie;
    cookie = "";
    expect((await get(`/m/api/smooth/info?${query()}`)).status).toBe(401);
    expect((await get(`/m/api/smooth/stream?${query()}`)).status).toBe(401);
    expect((await make(ASK)).status).toBe(401);
    cookie = signedIn;

    expect((await make(ASK, { origin: "http://evil.example" })).status).toBe(403);
    expect((await get(`/m/api/smooth/info?${query({ method: "magic" })}`)).status).toBe(400);
    expect((await get(`/m/api/smooth/stream?${query({ screen: "-1" })}`)).status).toBe(400);
    expect((await make({ account: ASK.account })).status).toBe(400);
    expect((await get(`/m/api/smooth/info?${query({ path: "Video/absent.mp4" })}`)).status).toBe(404);
    expect((await get(`/m/api/smooth/info?${query({ path: "../../home/settings.json" })}`)).status).toBeGreaterThanOrEqual(400);
  });

  it.skipIf(!ready)("streams a video, keeps the copy at 1× and keeps nothing at another speed", { timeout: 60_000 }, async () => {
    type Info = { needed: boolean; saved: string | null; duration: number; ai: unknown };
    const info = async (patch: Record<string, string> = {}) => (await (await get(`/m/api/smooth/info?${query(patch)}`)).json()) as Info;
    const cache = join(process.env.GATHER_HOME!, "smooth-cache");
    const copies = async () => (await readdir(cache).catch(() => [] as string[])).filter((name) => name.endsWith(".mp4") && !name.includes("part"));

    expect(await info()).toMatchObject({ needed: true, saved: null, ai: null });

    const fast = await get(`/m/api/smooth/stream?${query()}&speed=2&start=0`);
    // 60 frames a second on screen at 2× is what the video already has.
    expect(fast.status).toBe(409);
    const slow = await get(`/m/api/smooth/stream?${query()}&speed=0.5&start=0`);
    expect([slow.status, slow.headers.get("content-type")]).toEqual([200, "video/mp4"]);
    expect((await slow.arrayBuffer()).byteLength).toBeGreaterThan(10_000);

    const normal = await get(`/m/api/smooth/stream?${query()}&speed=1&start=0`);
    expect(normal.status).toBe(200);
    expect((await normal.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    await expect.poll(async () => (await info()).saved, { timeout: 20_000 }).toMatch(/^[0-9a-f]{40}-60000$/);
    // Only the 1× video was kept.
    expect(await copies()).toHaveLength(1);

    const saved = (await info()).saved!;
    expect((await get(`/m/api/smooth/file?key=${saved}`)).status).toBe(200);
    expect(await info({ target: "x2", path: ASK.path })).toMatchObject({ needed: true });
  });
});
