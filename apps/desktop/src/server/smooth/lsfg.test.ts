// @vitest-environment node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { LSFG_VERSIONS, lsfgNotInDll } from "@grabberx/shared/lib/lsfg";
import { dllStamp, findLosslessDll, lsfgShaderBundle, lsfgStatus, lsfgToolsDir, lsfgVersions } from "@/server/smooth/lsfg";
import { describeSmooth } from "@/server/smooth/request";
import { saveSmoothSettings } from "@/server/smooth/settings";
import { planOf, spanOf, startStream } from "@/server/smooth/stream";
import { fileSandbox, put } from "@/test/kit";
import { ffmpeg, hasFfmpeg, inspect, makeClip, probeClip } from "@/test/video";

vi.mock("server-only", () => ({}));

const box = fileSandbox();

// Needs `npm run build:lsfg`, a fetched ffmpeg and the user's own Lossless Scaling; skipped where one is missing.
const tools = lsfgToolsDir();
const installed = findLosslessDll("");
const versions = tools === null || installed === null ? [] : await lsfgVersions(installed);

describe.skipIf(versions.length === 0 || !hasFfmpeg()).each(LSFG_VERSIONS.filter((version) => versions.includes(version) || versions.length === 0))("LSFG %s on this PC", (lsfgVersion) => {
  it("makes twice the frames of a video", async () => {
    const file = join(box.root, `in-${lsfgVersion}.mp4`);
    makeClip(file);
    const settings = interpolationSettingsSchema.parse({ engine: "lsfg", lsfgVersion, lsfgDll: installed! });
    const plan = planOf(probeClip(file), settings)!;
    const stream = await startStream(ffmpeg, tools!, file, plan, spanOf(plan, 0), settings, "libx264");
    expect((await inspect(stream.body)).frames, stream.errors()).toBeGreaterThanOrEqual(118);
  }, 60_000);

  it("translates the DLL's shaders for a phone, once", async () => {
    const first = await lsfgShaderBundle(installed!, lsfgVersion);
    expect(first.id).toMatch(/^[0-9a-f]{16}$/);
    const data = readFileSync(first.path);
    expect(data.subarray(0, 4).toString()).toBe("LSFG");
    // The first shader's number says whose they are: 3.1's go from 255, 4's from 401.
    expect([data.readUInt32LE(8), data.readUInt32LE(12)]).toEqual(lsfgVersion === "4" ? [32, 401] : [48, 255]);
    expect((await lsfgShaderBundle(installed!, lsfgVersion)).path).toBe(first.path);
    // Both stay: the phones paired with this PC may each use another version.
    for (const other of versions) expect(existsSync((await lsfgShaderBundle(installed!, other)).path)).toBe(true);
    expect(existsSync(first.path)).toBe(true);
  }, 120_000);
});

describe.skipIf(tools === null || !hasFfmpeg())("a Lossless.dll without the version that was chosen", () => {
  it.each(LSFG_VERSIONS)("refuses LSFG %s and says why, never the other version in its place", async (lsfgVersion) => {
    const dll = await put(box.root, `old-${lsfgVersion}/Lossless.dll`, "no shaders in here");
    await put(box.media, "alice/Video/.keep");
    makeClip(join(box.media, "alice", "Video", `1_${LSFG_VERSIONS.indexOf(lsfgVersion)}.mp4`));
    await saveSmoothSettings({ engine: "lsfg", lsfgVersion, lsfgDll: dll, target: "60" });
    expect(await lsfgStatus(dll)).toEqual({ built: true, dll, versions: [] });
    expect(await describeSmooth("alice", `Video/1_${LSFG_VERSIONS.indexOf(lsfgVersion)}.mp4`, 60, true)).toEqual({ kind: "error", error: lsfgNotInDll(lsfgVersion), status: 501 });
  }, 60_000);
});

describe("finding the user's Lossless.dll", () => {
  it("takes the path set under Settings, no other when it is wrong, and tells versions of the DLL apart", () => {
    {
      const dll = join(box.root, "Lossless.dll");
      writeFileSync(dll, "not a real one");
      expect(findLosslessDll(`"${dll}"`)).toBe(dll);
      expect(findLosslessDll(join(box.root, "missing", "Lossless.dll"))).toBeNull();
      writeFileSync(join(box.root, "other.dll"), "x");
      expect(findLosslessDll(join(box.root, "other.dll"))).toBeNull();
    }

    {
      const dll = join(box.root, "Lossless.dll");
      writeFileSync(dll, "one");
      const before = dllStamp(dll);
      writeFileSync(dll, "a longer one");
      expect(dllStamp(dll)).not.toBe(before);
      expect(dllStamp(join(box.root, "missing.dll"))).toBe("none");
    }
  });
});
