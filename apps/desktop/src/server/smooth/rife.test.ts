// @vitest-environment node
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { renderLive } from "@/server/smooth/render";
import { describeSmooth } from "@/server/smooth/request";
import { rifeCacheFile, rifeToolsDir } from "@/server/smooth/rife";
import { saveSmoothSettings } from "@/server/smooth/settings";
import { planOf, spanOf, startStream } from "@/server/smooth/stream";
import { fileSandbox, put } from "@/test/kit";
import { ffmpeg, hasFfmpeg, inspect, makeClip, probeClip } from "@/test/video";

vi.mock("server-only", () => ({}));

const box = fileSandbox();

// Needs `npm run build:rife`, a fetched ffmpeg and a graphics card with Vulkan; skipped where one of the first two is missing.
const tools = rifeToolsDir();

describe.skipIf(tools === null || !hasFfmpeg())("RIFE on this PC", () => {
  const settings = interpolationSettingsSchema.parse({ engine: "rife4", rifeDetail: 360 });

  it("streams a video at twice its frames, also from the middle, and keeps the card's programs for the next start", async () => {
    const file = join(box.root, "in.mp4");
    makeClip(file, { sound: true });
    const plan = planOf(probeClip(file), settings)!;
    const count = async (from: number) => {
      const stream = await startStream(ffmpeg, tools!, file, plan, spanOf(plan, from), settings, "libx264");
      return { ...(await inspect(stream.body)), errors: stream.errors() };
    };
    const whole = await count(0);
    expect(whole.frames, whole.errors).toBeGreaterThanOrEqual(118);
    expect(statSync(rifeCacheFile()).size).toBeGreaterThan(100_000);
    const rest = await count(1);
    expect(rest.frames, rest.errors).toBeGreaterThanOrEqual(58);
    expect(rest.frames).toBeLessThanOrEqual(61);
  }, 60_000);

  it("makes a whole file, at a rate that is no multiple of the video's own", async () => {
    await put(box.media, "alice/Video/.keep");
    const file = join(box.media, "alice", "Video", "1_1.mp4");
    makeClip(file, { seconds: 1 });
    await saveSmoothSettings({ ...settings, target: "48" });
    const described = await describeSmooth("alice", "Video/1_1.mp4", 60, true);
    if (described.kind !== "ready") throw new Error(JSON.stringify(described));
    const { work } = described;
    expect(work.madeWith).toBe("RIFE 360p, 48 fps");
    const out = join(box.root, "out.mp4");
    const told: number[] = [];
    await renderLive(tools!, { ...work, out, codec: "libx264", onProgress: (done) => told.push(done) }).done;
    expect(existsSync(out)).toBe(true);
    expect(probeClip(out).fps).toBeCloseTo(48, 1);
    expect(told.at(-1)).toBeGreaterThan(0.9);
  }, 60_000);
});
