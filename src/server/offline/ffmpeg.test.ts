import { describe, expect, it } from "vitest";
import { OFFLINE_QUALITY_SPECS } from "@/lib/offline";
import { buildRemuxArgs, buildTranscodeArgs, parseVideoProbe } from "@/server/offline/ffmpeg";
import type { VideoProbe } from "@/server/offline/ffmpeg";

// Real `ffmpeg -i` output for clips made with the bundled ffmpeg, trimmed to the lines the parser reads.
const LOGS = {
  hd: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'hd.mp4':
  Metadata:
    major_brand     : isom
  Duration: 00:00:02.00, start: 0.000000, bitrate: 586 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 452 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
    Metadata:
      handler_name    : VideoHandler
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 116 kb/s (default)
    Metadata:
      handler_name    : SoundHandler
At least one output file must be specified`,
  rotated: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'rotated.mp4':
  Duration: 00:00:02.00, start: 0.000000, bitrate: 218 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 720x1280 [SAR 1:1 DAR 9:16], 211 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
    Metadata:
      handler_name    : VideoHandler
    Side data:
      Display Matrix: rotation of 90.00 degrees
At least one output file must be specified`,
  hevc: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'hevc.mp4':
  Duration: 00:00:02.00, start: 0.000000, bitrate: 124 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hev1 / 0x31766568), yuv420p10le(tv, progressive), 1280x720 [SAR 1:1 DAR 16:9], 105 kb/s, 60 fps, 60 tbr, 15360 tbn (default)
At least one output file must be specified`,
  webm: `Input #0, matroska,webm, from 'clip.webm':
  Duration: 00:00:02.01, start: 0.000000, bitrate: 271 kb/s
  Stream #0:0: Video: vp9 (Profile 1), gbrp(pc, gbr/unknown/unknown, progressive), 640x360, SAR 1:1 DAR 16:9, 24 fps, 24 tbr, 1k tbn
  Stream #0:1: Audio: opus, 48000 Hz, mono, fltp
At least one output file must be specified`,
  audioOnly: `Input #0, mp3, from 'audio.mp3':
  Duration: 00:00:02.00, start: 0.025057, bitrate: 66 kb/s
  Stream #0:0: Audio: mp3 (mp3float), 44100 Hz, mono, fltp, 64 kb/s, start 0.025057
At least one output file must be specified`,
  surround: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '444.mp4':
  Duration: 00:00:02.00, start: 0.000000, bitrate: 208 kb/s
  Stream #0:0[0x1](und): Video: h264 (High 4:4:4 Predictive) (avc1 / 0x31637661), yuv444p(progressive), 1280x720 [SAR 1:1 DAR 16:9], 113 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, 5.1, fltp, 79 kb/s (default)
At least one output file must be specified`,
  coverArt: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'song.m4a':
  Duration: 00:03:00.00, start: 0.000000, bitrate: 256 kb/s
  Stream #0:0[0x1](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 250 kb/s (default)
  Stream #0:1[0x0]: Video: mjpeg (Baseline), yuvj420p(pc, bt470bg/unknown/unknown), 500x500 [SAR 1:1 DAR 1:1], 90k tbr, 90k tbn (attached pic)`,
  noStreamBitrate: `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'x.mp4':
  Duration: 00:00:10.50, start: 0.000000, bitrate: 2128 kb/s
  Stream #0:0[0x1]: Video: h264 (Main), yuv420p, 1080x1920, 29.97 fps, 29.97 tbr, 30k tbn
  Stream #0:1[0x2]: Audio: aac, 44100 Hz, stereo, fltp, 128 kb/s`,
};

describe("parseVideoProbe", () => {
  it("reads a typical h264 + aac clip", () => {
    expect(parseVideoProbe(LOGS.hd)).toEqual({
      containers: ["mov", "mp4", "m4a", "3gp", "3g2", "mj2"],
      durationSec: 2,
      videoCodec: "h264",
      pixFmt: "yuv420p",
      width: 1920,
      height: 1080,
      fps: 30,
      videoKbps: 452,
      audio: { codec: "aac", kbps: 116, channels: 2 },
    });
  });

  it("reports the size a viewer sees when the clip is stored sideways", () => {
    expect(parseVideoProbe(LOGS.rotated)).toMatchObject({ width: 1280, height: 720 });
  });

  it("reads a 10-bit HEVC clip with no audio", () => {
    expect(parseVideoProbe(LOGS.hevc)).toMatchObject({ videoCodec: "hevc", pixFmt: "yuv420p10le", fps: 60, audio: null });
  });

  it("reads a WebM with VP9 and mono Opus", () => {
    expect(parseVideoProbe(LOGS.webm)).toMatchObject({
      containers: ["matroska", "webm"],
      videoCodec: "vp9",
      pixFmt: "gbrp",
      width: 640,
      height: 360,
      fps: 24,
      audio: { codec: "opus", channels: 1 },
    });
  });

  it("counts the channels of surround audio", () => {
    expect(parseVideoProbe(LOGS.surround)).toMatchObject({ pixFmt: "yuv444p", audio: { codec: "aac", channels: 6, kbps: 79 } });
  });

  it("has no video for an audio file or for cover art alone", () => {
    expect(parseVideoProbe(LOGS.audioOnly)).toBeNull();
    expect(parseVideoProbe(LOGS.coverArt)).toBeNull();
    expect(parseVideoProbe("")).toBeNull();
  });

  it("works out the picture bitrate from the container when the stream does not state one", () => {
    expect(parseVideoProbe(LOGS.noStreamBitrate)).toMatchObject({ width: 1080, height: 1920, fps: 29.97, videoKbps: 2000, durationSec: 10.5 });
  });
});

const probe = (over: Partial<VideoProbe> = {}): VideoProbe => ({
  containers: ["mov", "mp4"],
  durationSec: 30,
  videoCodec: "h264",
  pixFmt: "yuv420p",
  width: 1920,
  height: 1080,
  fps: 30,
  videoKbps: 8000,
  audio: { codec: "aac", kbps: 128, channels: 2 },
  ...over,
});

describe("buildTranscodeArgs", () => {
  const high = OFFLINE_QUALITY_SPECS.high;
  const base = { source: "in.mp4", output: "out.mp4", threads: 3 };

  function after(args: string[], flag: string): string | undefined {
    return args[args.indexOf(flag) + 1];
  }

  it("encodes H.264 at the quality's constant rate factor, capped, with the index at the front for streaming", () => {
    const args = buildTranscodeArgs({ ...base, probe: probe(), spec: high, codec: "libx264" });
    expect(after(args, "-crf")).toBe(String(high.crf));
    expect(after(args, "-maxrate")).toBe(`${high.maxKbps}k`);
    expect(after(args, "-pix_fmt")).toBe("yuv420p");
    expect(after(args, "-threads")).toBe("3");
    expect(after(args, "-movflags")).toBe("+faststart");
    expect(args.at(-1)).toBe("out.mp4");
    expect(args).not.toContain("-vf");
  });

  it("scales by the short edge so a portrait clip keeps its detail", () => {
    const portrait = buildTranscodeArgs({ ...base, probe: probe({ width: 2160, height: 3840 }), spec: high, codec: "libx264" });
    expect(after(portrait, "-vf")).toBe("scale=1080:-2:flags=lanczos");
    const landscape = buildTranscodeArgs({ ...base, probe: probe({ width: 3840, height: 2160 }), spec: high, codec: "libx264" });
    expect(after(landscape, "-vf")).toBe("scale=-2:1080:flags=lanczos");
    const compact = buildTranscodeArgs({ ...base, probe: probe({ width: 1920, height: 1080 }), spec: OFFLINE_QUALITY_SPECS.compact, codec: "libx264" });
    expect(after(compact, "-vf")).toBe("scale=-2:720:flags=lanczos");
  });

  it("caps the frame rate at 60", () => {
    const args = buildTranscodeArgs({ ...base, probe: probe({ fps: 120 }), spec: high, codec: "libx264" });
    expect(after(args, "-vf")).toBe("fps=60");
  });

  it("copies AAC stereo audio and re-encodes anything else to stereo AAC", () => {
    expect(after(buildTranscodeArgs({ ...base, probe: probe(), spec: high, codec: "libx264" }), "-c:a")).toBe("copy");
    const opus = buildTranscodeArgs({ ...base, probe: probe({ audio: { codec: "opus", kbps: 96, channels: 2 } }), spec: high, codec: "libx264" });
    expect(after(opus, "-c:a")).toBe("aac");
    expect(after(opus, "-b:a")).toBe(`${high.audioKbps}k`);
    expect(after(opus, "-ac")).toBe("2");
    const surround = buildTranscodeArgs({ ...base, probe: probe({ audio: { codec: "aac", kbps: 300, channels: 6 } }), spec: high, codec: "libx264" });
    expect(after(surround, "-c:a")).toBe("aac");
    expect(buildTranscodeArgs({ ...base, probe: probe({ audio: null }), spec: high, codec: "libx264" })).toContain("-an");
  });

  it("builds each hardware encoder's own arguments", () => {
    const nvenc = buildTranscodeArgs({ ...base, probe: probe(), spec: high, codec: "h264_nvenc" });
    expect(after(nvenc, "-c:v")).toBe("h264_nvenc");
    expect(after(nvenc, "-cq")).toBe(String(high.crf));
    const qsv = buildTranscodeArgs({ ...base, probe: probe(), spec: high, codec: "h264_qsv" });
    expect(after(qsv, "-global_quality")).toBe(String(high.crf));
    expect(after(qsv, "-pix_fmt")).toBe("nv12");
    const amf = buildTranscodeArgs({ ...base, probe: probe(), spec: high, codec: "h264_amf" });
    expect(after(amf, "-c:v")).toBe("h264_amf");
  });

  it("keeps the first video and audio track only, and drops metadata that could leak location", () => {
    const args = buildTranscodeArgs({ ...base, probe: probe(), spec: high, codec: "libx264" });
    expect(args.join(" ")).toContain("-map 0:v:0 -map 0:a:0?");
    expect(args.join(" ")).toContain("-map_metadata -1");
  });
});

describe("buildRemuxArgs", () => {
  it("copies the streams into a plain MP4", () => {
    const args = buildRemuxArgs("in.mov", "out.mp4");
    expect(args.join(" ")).toContain("-c copy");
    expect(args).toContain("+faststart");
    expect(args.at(-1)).toBe("out.mp4");
  });
});
