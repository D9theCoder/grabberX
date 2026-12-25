// @vitest-environment node
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { revokeAllDevices } from "@/server/mobile/devices";
import { createPairingToken, resetPairingState } from "@/server/mobile/pairing";
import { findLosslessDll, lsfgToolsDir } from "@/server/smooth/lsfg";
import { saveSmoothSettings } from "@/server/smooth/settings";
import { smoothToolsDir } from "@/server/smooth/stream";
import { fileSandbox, put } from "@/test/kit";
import { hasFfmpeg, makeClip } from "@/test/video";

vi.mock("server-only", () => ({}));

/** A phone asking the PC to smooth a video. */

// The tests that run open-svpflow are skipped where it or ffmpeg is missing, as in CI.
const ready = smoothToolsDir() !== null && hasFfmpeg();

const ASK = { account: "smooth_acct", path: "Video/1_1.mp4", method: "search", target: "60", match: "1", screen: "120" };
const query = (patch: Record<string, string> = {}) => new URLSearchParams({ ...ASK, ...patch }).toString();

const box = fileSandbox();
let gateway: GatewayHandle;
let session = "";

const url = (path: string) => `http://127.0.0.1:${gateway.port}${path}`;
const get = (path: string, cookie = session) => fetch(url(path), { headers: { "x-forwarded-proto": "https", cookie } });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url(path), { method: "POST", headers: { "x-forwarded-proto": "https", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const make = (body: unknown, headers: Record<string, string> = { cookie: session }) => post("/m/api/smooth/make", body, headers);

beforeAll(async () => {
  const videos = join(box.media, ASK.account, "Video");
  await mkdir(videos, { recursive: true });
  if (ready) makeClip(join(videos, "1_1.mp4"), { sound: true });
  const { createMobileHooks } = await import("@/server/mobile/hooks");
  gateway = await startGateway({ port: 0, host: "127.0.0.1", upstreamPort: 1, ...createMobileHooks() });
  const paired = await post("/m/api/pair", { token: createPairingToken().token });
  session = (paired.headers.get("set-cookie") ?? "").split(";")[0]!;
});

// Registered after the sandbox's own hook, so it runs first: the folders go once the gateway is closed.
afterAll(async () => {
  resetPairingState();
  await revokeAllDevices();
  await gateway.close();
});

describe("the LSFG shaders a phone is given", () => {
  const ask = async (search: string) => {
    const answer = await get(`/m/api/smooth/lsfg${search}`);
    return { status: answer.status, body: (await answer.json()) as { id?: string; version?: string; error?: string } };
  };

  it("are refused by name when the version is unknown, or not in the PC's Lossless.dll", async () => {
    expect(await ask("?version=9")).toMatchObject({ status: 400, body: { error: expect.stringContaining("Update grabberX on your PC") } });
    if (lsfgToolsDir() === null) return;
    await saveSmoothSettings({ lsfgDll: await put(box.root, "old/Lossless.dll", "no shaders in here") });
    expect(await ask("?version=4")).toMatchObject({ status: 404, body: { error: expect.stringContaining("has no LSFG 4.") } });
    expect(await ask("")).toMatchObject({ status: 404, body: { error: expect.stringContaining("has no LSFG 3.1.") } });
  });

  it.skipIf(lsfgToolsDir() === null || findLosslessDll("") === null)("are 3.1's for a phone that names no version, and 4's only for one that asks for them", { timeout: 120_000 }, async () => {
    await saveSmoothSettings({ engine: "lsfg", lsfgVersion: "4" });
    const [old, four] = [await ask(""), await ask("?version=4")];
    expect([old.body.version, four.body.version]).toEqual(["3.1", "4"]);
    expect(old.body.id).not.toBe(four.body.id);
    const shaders = async (search: string) => Buffer.from(await (await get(`/m/api/smooth/lsfg${search}`)).arrayBuffer()).readUInt32LE(8);
    expect([await shaders("?bundle=1"), await shaders("?version=3.1&bundle=1"), await shaders("?version=4&bundle=1")]).toEqual([48, 48, 32]);
    expect((await ask("")).body.id).toBe(old.body.id);
  });
});

describe("smooth motion for a phone", () => {
  it("answers only a paired phone, from this app's own page, with a request it can read", async () => {
    expect((await get(`/m/api/smooth/info?${query()}`, "")).status).toBe(401);
    expect((await get(`/m/api/smooth/stream?${query()}`, "")).status).toBe(401);
    expect((await make(ASK, {})).status).toBe(401);
    expect((await make(ASK, { cookie: session, origin: "http://evil.example" })).status).toBe(403);
    expect((await get(`/m/api/smooth/info?${query({ method: "magic" })}`)).status).toBe(400);
    expect((await get(`/m/api/smooth/stream?${query({ screen: "-1" })}`)).status).toBe(400);
    expect((await make({ account: ASK.account })).status).toBe(400);
    expect((await get(`/m/api/smooth/info?${query({ path: "Video/absent.mp4" })}`)).status).toBe(404);
    expect((await get(`/m/api/smooth/info?${query({ path: "../../home/settings.json" })}`)).status).toBeGreaterThanOrEqual(400);
  });

  it.skipIf(!ready)("streams a video, keeps the copy at 1× and keeps nothing at another speed", { timeout: 60_000 }, async () => {
    type Info = { needed: boolean; saved: string | null; duration: number; ai: unknown };
    const info = async (patch: Record<string, string> = {}) => (await (await get(`/m/api/smooth/info?${query(patch)}`)).json()) as Info;
    const stream = (speed: number) => get(`/m/api/smooth/stream?${query()}&speed=${speed}&start=0`);
    const cache = join(process.env.GATHER_HOME!, "smooth-cache");
    const copies = async () => (await readdir(cache).catch(() => [] as string[])).filter((name) => name.endsWith(".mp4") && !name.includes("part"));

    expect(await info()).toMatchObject({ needed: true, saved: null, ai: null });
    // 60 frames a second on screen at 2× is what the video already has.
    expect((await stream(2)).status).toBe(409);
    const slow = await stream(0.5);
    expect([slow.status, slow.headers.get("content-type")]).toEqual([200, "video/mp4"]);
    expect((await slow.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    const normal = await stream(1);
    expect(normal.status).toBe(200);
    expect((await normal.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    await expect.poll(async () => (await info()).saved, { timeout: 20_000 }).toMatch(/^[0-9a-f]{40}-60000$/);
    // Only the 1× video was kept.
    expect(await copies()).toHaveLength(1);
    expect((await get(`/m/api/smooth/file?key=${(await info()).saved!}`)).status).toBe(200);
    expect(await info({ target: "x2" })).toMatchObject({ needed: true });
  });
});
