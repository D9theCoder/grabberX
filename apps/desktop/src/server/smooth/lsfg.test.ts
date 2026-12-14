// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { devRoot } from "@/server/dev-root";
import { parseVideoProbe } from "@/server/offline/ffmpeg";
import { dllStamp, findLosslessDll, lsfgShaderBundle, lsfgToolsDir } from "@/server/smooth/lsfg";
import { planOf, spanOf, startStream } from "@/server/smooth/stream";

vi.mock("server-only", () => ({}));

const folder = mkdtempSync(join(tmpdir(), "grabberx-lsfg-"));
process.env.GATHER_HOME = join(folder, "home");
afterAll(() => rmSync(folder, { recursive: true, force: true }));

// Needs `npm run build:lsfg`, a fetched ffmpeg and the user's own Lossless Scaling; skipped where one is missing.
const ffmpeg = join(devRoot(), "build", "ffmpeg", "ffmpeg.exe");
const tools = lsfgToolsDir();
const installed = findLosslessDll("");
const ready = tools !== null && installed !== null && spawnSync(ffmpeg, ["-version"]).status === 0;

describe.skipIf(!ready)("LSFG on this PC", () => {
  it("makes twice the frames of a video", async () => {
    const file = join(folder, "in.mp4");
    spawnSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-t", "2", "-pix_fmt", "yuv420p", "-c:v", "libx264", file]);
    const info = parseVideoProbe(spawnSync(ffmpeg, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr)!;
    const settings = interpolationSettingsSchema.parse({ engine: "lsfg", lsfgDll: installed! });
    const plan = planOf(info, settings)!;
    const stream = await startStream(ffmpeg, tools!, file, plan, spanOf(plan, 0), settings, "libx264");
    const chunks: Buffer[] = [];
    for await (const chunk of stream.body) chunks.push(chunk as Buffer);
    const counted = spawnSync(ffmpeg, ["-hide_banner", "-i", "pipe:0", "-map", "0:v:0", "-f", "null", "-"], { input: Buffer.concat(chunks), encoding: "utf8" });
    const frames = Number([...counted.stderr.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
    expect(frames, stream.errors()).toBeGreaterThanOrEqual(118);
  }, 60_000);

  it("translates the DLL's shaders for a phone, once", async () => {
    const first = await lsfgShaderBundle(installed!);
    expect(first.id).toMatch(/^[0-9a-f]{16}$/);
    const data = readFileSync(first.path);
    expect(data.subarray(0, 4).toString()).toBe("LSFG");
    expect(data.readUInt32LE(8)).toBe(48);
    expect((await lsfgShaderBundle(installed!)).path).toBe(first.path);
  }, 120_000);
});

describe("finding the user's Lossless.dll", () => {
  it("takes the path set under Settings, quoted as Explorer copies it, and no other when it is wrong", () => {
    const dll = join(folder, "Lossless.dll");
    writeFileSync(dll, "not a real one");
    expect(findLosslessDll(`"${dll}"`)).toBe(dll);
    expect(findLosslessDll(join(folder, "missing", "Lossless.dll"))).toBeNull();
    writeFileSync(join(folder, "other.dll"), "x");
    expect(findLosslessDll(join(folder, "other.dll"))).toBeNull();
  });

  it("tells one version of the DLL from another", () => {
    const dll = join(folder, "Lossless.dll");
    writeFileSync(dll, "one");
    const before = dllStamp(dll);
    writeFileSync(dll, "a longer one");
    expect(dllStamp(dll)).not.toBe(before);
    expect(dllStamp(join(folder, "missing.dll"))).toBe("none");
  });
});
