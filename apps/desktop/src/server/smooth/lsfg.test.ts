// @vitest-environment node
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { dllStamp, findLosslessDll, lsfgShaderBundle, lsfgToolsDir } from "@/server/smooth/lsfg";
import { planOf, spanOf, startStream } from "@/server/smooth/stream";
import { fileSandbox } from "@/test/kit";
import { ffmpeg, hasFfmpeg, inspect, makeClip, probeClip } from "@/test/video";

vi.mock("server-only", () => ({}));

const box = fileSandbox();

// Needs `npm run build:lsfg`, a fetched ffmpeg and the user's own Lossless Scaling; skipped where one is missing.
const tools = lsfgToolsDir();
const installed = findLosslessDll("");

describe.skipIf(tools === null || installed === null || !hasFfmpeg())("LSFG on this PC", () => {
  it("makes twice the frames of a video", async () => {
    const file = join(box.root, "in.mp4");
    makeClip(file);
    const settings = interpolationSettingsSchema.parse({ engine: "lsfg", lsfgDll: installed! });
    const plan = planOf(probeClip(file), settings)!;
    const stream = await startStream(ffmpeg, tools!, file, plan, spanOf(plan, 0), settings, "libx264");
    expect((await inspect(stream.body)).frames, stream.errors()).toBeGreaterThanOrEqual(118);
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
    const dll = join(box.root, "Lossless.dll");
    writeFileSync(dll, "not a real one");
    expect(findLosslessDll(`"${dll}"`)).toBe(dll);
    expect(findLosslessDll(join(box.root, "missing", "Lossless.dll"))).toBeNull();
    writeFileSync(join(box.root, "other.dll"), "x");
    expect(findLosslessDll(join(box.root, "other.dll"))).toBeNull();
  });

  it("tells one version of the DLL from another", () => {
    const dll = join(box.root, "Lossless.dll");
    writeFileSync(dll, "one");
    const before = dllStamp(dll);
    writeFileSync(dll, "a longer one");
    expect(dllStamp(dll)).not.toBe(before);
    expect(dllStamp(join(box.root, "missing.dll"))).toBe("none");
  });
});
