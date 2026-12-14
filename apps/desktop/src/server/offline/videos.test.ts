import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import { chooseCodec, isFastStartMp4, prepareVideo } from "@/server/offline/videos";
import { put, fileSandbox } from "@/test/kit";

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

const box = fileSandbox();

describe("prepareVideo", () => {
  it("makes the copies folder when no other copy has yet", async () => {
    const result = await prepareVideo({
      exe: "ffmpeg",
      sourcePath: join(box.root, "clip.mp4"),
      sourceSize: 10,
      fileName: "clip.mp4",
      outputPath: join(box.root, "offline-files", "copy.mp4"),
      spec: OFFLINE_QUALITY_SPECS.balanced,
      gpu: null,
      threads: 1,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ kind: "file", size: 3 });
  });
});

function mp4Box(type: string, bodyBytes: number): Buffer {
  const buf = Buffer.alloc(8 + bodyBytes);
  buf.writeUInt32BE(8 + bodyBytes, 0);
  buf.write(type, 4, 4, "latin1");
  return buf;
}

describe("isFastStartMp4", () => {
  it.each([
    ["moov before mdat", ["ftyp", "moov", "mdat"], true],
    ["mdat before moov", ["ftyp", "mdat", "moov"], false],
  ])("tells %s", async (name, types, expected) => {
    const file = await put(box.root, `${name}.mp4`, Buffer.concat(types.map((type) => mp4Box(type, 16))));
    expect(await isFastStartMp4(file)).toBe(expected);
  });
});

describe("chooseCodec", () => {
  it("keeps short videos on the processor unless the graphics card is chosen for all", () => {
    const clip = (durationSec: number) => ({ durationSec }) as Parameters<typeof chooseCodec>[0];
    expect(chooseCodec(clip(30), "h264_nvenc")).toBe("libx264");
    expect(chooseCodec(clip(300), "h264_nvenc")).toBe("h264_nvenc");
    expect(chooseCodec(clip(30), "h264_nvenc", true)).toBe("h264_nvenc");
    expect(chooseCodec(clip(30), null, true)).toBe("libx264");
  });
});
