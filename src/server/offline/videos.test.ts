import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OFFLINE_QUALITY_SPECS } from "@/lib/offline";
import { parseVideoProbe, probeVideo } from "@/server/offline/ffmpeg";
import type { VideoProbe } from "@/server/offline/ffmpeg";
import { chooseCodec, decideVideo, prepareVideo, transcodeTimeoutMs } from "@/server/offline/videos";

const high = OFFLINE_QUALITY_SPECS.high;
const compact = OFFLINE_QUALITY_SPECS.compact;

const probe = (over: Partial<VideoProbe> = {}): VideoProbe => ({
  containers: ["mov", "mp4"],
  durationSec: 30,
  videoCodec: "h264",
  pixFmt: "yuv420p",
  width: 720,
  height: 1280,
  fps: 30,
  videoKbps: 1500,
  audio: { codec: "aac", kbps: 128, channels: 2 },
  ...over,
});

describe("decideVideo", () => {
  it("serves a small playable MP4 as it is", () => {
    expect(decideVideo(probe(), "1_1.mp4", high)).toEqual({ action: "pass" });
    expect(decideVideo(probe({ audio: null }), "1_1.m4v", high)).toEqual({ action: "pass" });
  });

  it("rewraps a small playable video in another container without touching the pictures", () => {
    expect(decideVideo(probe(), "1_1.mov", high)).toEqual({ action: "remux" });
    expect(decideVideo(probe(), "1_1.webm", high)).toEqual({ action: "remux" });
  });

  it("re-encodes a video bigger than the quality's short edge", () => {
    expect(decideVideo(probe({ width: 2160, height: 3840 }), "1_1.mp4", high)).toEqual({ action: "transcode", reason: "large" });
    expect(decideVideo(probe({ width: 1280, height: 720 }), "1_1.mp4", compact)).toEqual({ action: "pass" });
    expect(decideVideo(probe({ width: 1920, height: 1080 }), "1_1.mp4", compact)).toEqual({ action: "transcode", reason: "large" });
  });

  it("allows a few pixels over the short edge, such as 1088 for a 1080p clip", () => {
    expect(decideVideo(probe({ width: 1088, height: 1920 }), "1_1.mp4", high)).toEqual({ action: "pass" });
  });

  it("re-encodes a video that is too heavy for its size, with a stricter limit below 720p", () => {
    expect(decideVideo(probe({ videoKbps: 9000 }), "1_1.mp4", high)).toEqual({ action: "transcode", reason: "heavy" });
    expect(decideVideo(probe({ videoKbps: 3900 }), "1_1.mp4", high)).toEqual({ action: "pass" });
    expect(decideVideo(probe({ videoKbps: 4100 }), "1_1.mp4", high)).toEqual({ action: "transcode", reason: "heavy" });
    expect(decideVideo(probe({ width: 1080, height: 1920, videoKbps: 6000 }), "1_1.mp4", high)).toEqual({ action: "pass" });
  });

  it("re-encodes a clip above 60 fps", () => {
    expect(decideVideo(probe({ fps: 120 }), "1_1.mp4", high)).toEqual({ action: "transcode", reason: "heavy" });
  });

  it("re-encodes what a phone browser may not play", () => {
    expect(decideVideo(probe({ videoCodec: "hevc" }), "1_1.mp4", high)).toEqual({ action: "transcode", reason: "incompatible" });
    expect(decideVideo(probe({ pixFmt: "yuv420p10le" }), "1_1.mp4", high)).toEqual({ action: "transcode", reason: "incompatible" });
    expect(decideVideo(probe({ pixFmt: "yuv444p" }), "1_1.mp4", high)).toEqual({ action: "transcode", reason: "incompatible" });
    expect(decideVideo(probe({ audio: { codec: "opus", kbps: 96, channels: 2 } }), "1_1.mp4", high)).toEqual({
      action: "transcode",
      reason: "incompatible",
    });
  });

  it("treats a video without a stated bitrate as efficient", () => {
    expect(decideVideo(probe({ videoKbps: null }), "1_1.mp4", high)).toEqual({ action: "pass" });
  });
});

describe("chooseCodec and transcodeTimeoutMs", () => {
  it("uses the graphics card only for long videos, where the wait matters more than the extra size", () => {
    expect(chooseCodec(probe({ durationSec: 60 }), "h264_nvenc")).toBe("libx264");
    expect(chooseCodec(probe({ durationSec: 600 }), "h264_nvenc")).toBe("h264_nvenc");
    expect(chooseCodec(probe({ durationSec: 600 }), null)).toBe("libx264");
    expect(chooseCodec(probe({ durationSec: null }), "h264_qsv")).toBe("libx264");
  });

  it("allows time in proportion to the length, within a floor and a ceiling", () => {
    expect(transcodeTimeoutMs(probe({ durationSec: 5 }))).toBe(10 * 60 * 1000);
    expect(transcodeTimeoutMs(probe({ durationSec: 600 }))).toBe(600 * 10_000);
    expect(transcodeTimeoutMs(probe({ durationSec: 100_000 }))).toBe(3 * 60 * 60 * 1000);
    expect(transcodeTimeoutMs(probe({ durationSec: null }))).toBe(30 * 60 * 1000);
  });
});

// These run the ffmpeg that ships with the app, so they prove the arguments work, not just that they look right.
const bundledFfmpeg = resolve("build", "ffmpeg", "ffmpeg.exe");
const realFfmpeg = existsSync(bundledFfmpeg) ? bundledFfmpeg : null;

describe.skipIf(realFfmpeg === null)("prepareVideo with the bundled ffmpeg", () => {
  let sandbox = "";
  const clips: Record<string, string> = {};

  function make(name: string, args: string[]): string {
    const out = join(sandbox, name);
    execFileSync(realFfmpeg!, ["-hide_banner", "-loglevel", "error", "-y", ...args, out], { stdio: "pipe" });
    clips[name] = out;
    return out;
  }

  beforeAll(() => {
    sandbox = require("node:fs").mkdtempSync(join(tmpdir(), "gather-video-"));
    const color = (size: string, rate = 30) => ["-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${rate}:d=2`];
    const sine = ["-f", "lavfi", "-i", "sine=frequency=440:d=2"];
    make("small.mp4", [...color("640x1136"), ...sine, "-c:v", "libx264", "-b:v", "900k", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k"]);
    make("small.mov", [...color("640x1136"), "-c:v", "libx264", "-b:v", "900k", "-pix_fmt", "yuv420p", "-an"]);
    make("heavy.mp4", [...color("1280x720"), ...sine, "-c:v", "libx264", "-b:v", "14000k", "-minrate", "14000k", "-maxrate", "14000k", "-bufsize", "28000k", "-x264-params", "nal-hrd=cbr", "-pix_fmt", "yuv420p", "-c:a", "aac"]);
    make("large.mp4", [...color("2560x1440"), "-c:v", "libx264", "-crf", "30", "-pix_fmt", "yuv420p", "-an"]);
    make("hevc.mp4", [...color("640x360"), "-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-an"]);
    make("vp9.webm", [...color("640x360"), ...sine, "-c:v", "libvpx-vp9", "-b:v", "400k", "-c:a", "libopus"]);
  }, 120_000);

  afterAll(async () => {
    if (sandbox) await rm(sandbox, { recursive: true, force: true });
  });

  const base = () => ({ exe: realFfmpeg!, gpu: null, threads: 2, spec: high, signal: new AbortController().signal });

  async function run(name: string, spec = high) {
    const source = clips[name]!;
    const info = await stat(source);
    const outputPath = join(sandbox, `out-${name}.mp4`);
    const result = await prepareVideo({ ...base(), spec, sourcePath: source, sourceSize: info.size, fileName: name, outputPath });
    return { result, outputPath, sourceSize: info.size };
  }

  async function probed(path: string): Promise<VideoProbe> {
    const found = await probeVideo(realFfmpeg!, path);
    expect(found).not.toBeNull();
    return found!;
  }

  it("serves a small playable MP4 as it is and writes nothing", async () => {
    const { result, outputPath } = await run("small.mp4");
    expect(result).toEqual({ kind: "pass" });
    expect(existsSync(outputPath)).toBe(false);
  });

  it("rewraps a small MOV into an MP4 with the same pictures", async () => {
    const { result, outputPath } = await run("small.mov");
    expect(result.kind).toBe("file");
    const out = await probed(outputPath);
    expect(out).toMatchObject({ videoCodec: "h264", pixFmt: "yuv420p", width: 640, height: 1136 });
  });

  it("shrinks a heavy video and keeps it H.264 yuv420p with its sound", async () => {
    const { result, outputPath, sourceSize } = await run("heavy.mp4");
    expect(result.kind).toBe("file");
    const out = await probed(outputPath);
    expect(out).toMatchObject({ videoCodec: "h264", pixFmt: "yuv420p", width: 1280, height: 720 });
    expect(out.audio?.codec).toBe("aac");
    expect((await stat(outputPath)).size).toBeLessThan(sourceSize * 0.85);
  });

  it("scales a large video to the short edge, keeping the shape", async () => {
    const { result, outputPath } = await run("large.mp4");
    expect(result.kind).toBe("file");
    const out = await probed(outputPath);
    expect(out).toMatchObject({ videoCodec: "h264", width: 1920, height: 1080 });
    const compactRun = await run("large.mp4", compact);
    expect(compactRun.result.kind).toBe("file");
    expect(await probed(compactRun.outputPath)).toMatchObject({ width: 1280, height: 720 });
  });

  it("converts HEVC and VP9 into H.264 a phone can play", async () => {
    for (const name of ["hevc.mp4", "vp9.webm"]) {
      const { result, outputPath } = await run(name);
      expect(result.kind, name).toBe("file");
      expect(await probed(outputPath), name).toMatchObject({ videoCodec: "h264", pixFmt: "yuv420p" });
    }
  });

  it("puts the index at the front of the MP4 so it can start playing before it is all there", async () => {
    const { outputPath } = await run("heavy.mp4");
    const { readFile } = await import("node:fs/promises");
    const head = (await readFile(outputPath)).subarray(0, 4096);
    expect(head.includes(Buffer.from("moov"))).toBe(true);
  });

  it("leaves no temporary file behind", async () => {
    await run("heavy.mp4");
    const leftovers = (await readdir(sandbox)).filter((name) => name.includes(".tmp"));
    expect(leftovers).toEqual([]);
  });

  it("reports an abort without leaving anything behind", async () => {
    const source = clips["heavy.mp4"]!;
    const controller = new AbortController();
    controller.abort();
    const outputPath = join(sandbox, "aborted.mp4");
    const result = await prepareVideo({ ...base(), signal: controller.signal, sourcePath: source, sourceSize: 1, fileName: "heavy.mp4", outputPath });
    expect(result).toEqual({ kind: "aborted" });
    expect(existsSync(outputPath)).toBe(false);
  });

  it("fails cleanly on a file that is not a video", async () => {
    const bad = join(sandbox, "bad.mp4");
    await writeFile(bad, "not a video at all");
    const result = await prepareVideo({ ...base(), sourcePath: bad, sourceSize: 18, fileName: "bad.mp4", outputPath: join(sandbox, "bad-out.mp4") });
    expect(result.kind).toBe("failed");
  });

  it("probes the real files the way the parser expects", async () => {
    const found = await probed(clips["small.mp4"]!);
    expect(found).toMatchObject({ width: 640, height: 1136, audio: { codec: "aac" } });
    expect(parseVideoProbe("no streams")).toBeNull();
  });
});
