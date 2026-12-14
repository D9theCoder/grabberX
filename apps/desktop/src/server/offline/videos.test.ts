import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import { chooseCodec, isFastStartMp4, prepareVideo } from "@/server/offline/videos";

vi.mock("@/server/offline/ffmpeg", () => ({
  probeVideo: async () => ({ videoCodec: "hevc", pixFmt: "yuv420p", audio: null, width: 640, height: 360, fps: 30, videoKbps: 500, durationSec: 2 }),
  buildRemuxArgs: (_source: string, output: string) => [output],
  buildTranscodeArgs: ({ output }: { output: string }) => [output],
  // Like ffmpeg, it fails unless the folder it writes into is already there.
  runFfmpeg: async (_exe: string, args: string[]) => {
    const output = args[args.length - 1]!;
    const there = existsSync(dirname(output));
    if (there) await writeFile(output, "mp4");
    return { ok: there, code: there ? 0 : -2, aborted: false, timedOut: false };
  },
}));

let folder: string | null = null;

afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
});

describe("prepareVideo", () => {
  it("makes the copies folder when no other copy has yet", async () => {
    folder = await mkdtemp(join(tmpdir(), "gather-video-"));
    const result = await prepareVideo({
      exe: "ffmpeg",
      sourcePath: join(folder, "clip.mp4"),
      sourceSize: 10,
      fileName: "clip.mp4",
      outputPath: join(folder, "offline-files", "copy.mp4"),
      spec: OFFLINE_QUALITY_SPECS.balanced,
      gpu: null,
      threads: 1,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ kind: "file", size: 3 });
  });
});

function box(type: string, bodyBytes: number): Buffer {
  const buf = Buffer.alloc(8 + bodyBytes);
  buf.writeUInt32BE(8 + bodyBytes, 0);
  buf.write(type, 4, 4, "latin1");
  return buf;
}

describe("isFastStartMp4", () => {
  it("detects moov before mdat vs mdat before moov", async () => {
    folder = await mkdtemp(join(tmpdir(), "gather-faststart-"));
    const fast = join(folder, "fast.mp4");
    const slow = join(folder, "slow.mp4");
    await writeFile(fast, Buffer.concat([box("ftyp", 12), box("moov", 16), box("mdat", 32)]));
    await writeFile(slow, Buffer.concat([box("ftyp", 12), box("mdat", 32), box("moov", 16)]));
    expect(await isFastStartMp4(fast)).toBe(true);
    expect(await isFastStartMp4(slow)).toBe(false);
  });
});

describe("chooseCodec", () => {
  const clip = (durationSec: number) => ({ durationSec }) as Parameters<typeof chooseCodec>[0];

  it("keeps short videos on the processor unless the graphics card is chosen for all", () => {
    expect(chooseCodec(clip(30), "h264_nvenc")).toBe("libx264");
    expect(chooseCodec(clip(300), "h264_nvenc")).toBe("h264_nvenc");
    expect(chooseCodec(clip(30), "h264_nvenc", true)).toBe("h264_nvenc");
    expect(chooseCodec(clip(30), null, true)).toBe("libx264");
  });
});
