import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { completeVideoDurations, mediaIndexVersion, recordDuration } from "@/server/media-index";
import { readTree } from "@/server/media-tree";
import { buildOfflineIndex } from "@/server/offline/index";
import { readVideoDuration } from "@/server/video-duration";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();

/** Builds a minimal ISO BMFF box with 32-bit size header. */
function box32(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

function mvhdV0(timescale: number, duration: number): Buffer {
  const body = Buffer.alloc(24);
  body[0] = 0; // version 0
  body.writeUInt32BE(timescale, 12);
  body.writeUInt32BE(duration, 16);
  return box32("mvhd", body);
}

function mvhdV1(timescale: number, durationHigh: number, durationLow: number): Buffer {
  const body = Buffer.alloc(36);
  body[0] = 1; // version 1
  body.writeUInt32BE(timescale, 20);
  body.writeUInt32BE(durationHigh, 24);
  body.writeUInt32BE(durationLow, 28);
  return box32("mvhd", body);
}

function mehdV0(duration: number): Buffer {
  const body = Buffer.alloc(8);
  body[0] = 0;
  body.writeUInt32BE(duration, 4);
  return box32("mehd", body);
}

/** Encodes a small EBML VINT size (< 127 bytes -> 1 byte, or < 16383 -> 2 bytes). */
function vint(size: number): Buffer {
  if (size < 0x7f) return Buffer.from([0x80 | size]);
  return Buffer.from([0x40 | ((size >> 8) & 0x3f), size & 0xff]);
}

function ebmlEl(idBytes: number[], data: Buffer): Buffer {
  return Buffer.concat([Buffer.from(idBytes), vint(data.length), data]);
}

function minimalWebm(durationMs: number, timestampScale = 1_000_000, useFloat64 = false): Buffer {
  const ebml = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], Buffer.from([0x42, 0x86, 0x81, 0x01]));
  const scaleBuf = Buffer.alloc(4);
  scaleBuf.writeUInt32BE(timestampScale, 0);
  const durBuf = Buffer.alloc(useFloat64 ? 8 : 4);
  if (useFloat64) durBuf.writeDoubleBE(durationMs, 0);
  else durBuf.writeFloatBE(durationMs, 0);
  const info = ebmlEl(
    [0x15, 0x49, 0xa9, 0x66],
    Buffer.concat([ebmlEl([0x2a, 0xd7, 0xb1], scaleBuf), ebmlEl([0x44, 0x89], durBuf)]),
  );
  const seg = ebmlEl([0x18, 0x53, 0x80, 0x67], info);
  return Buffer.concat([ebml, seg]);
}

describe("readVideoDuration", () => {
  it("reads duration from MP4 mvhd v0 with moov before or after mdat", async () => {
    const ftyp = box32("ftyp", Buffer.from("isom\0\0\x02\0isom"));
    const mdat = box32("mdat", Buffer.alloc(256));
    const moov = box32("moov", mvhdV0(1000, 15400));

    const fastStart = join(box.media, "fast.mp4");
    const tailMoov = join(box.media, "tail.mp4");
    await writeFile(fastStart, Buffer.concat([ftyp, moov, mdat]));
    await writeFile(tailMoov, Buffer.concat([ftyp, mdat, moov]));

    expect(await readVideoDuration(fastStart)).toBe(15.4);
    expect(await readVideoDuration(tailMoov)).toBe(15.4);
  });

  it("reads duration from MP4 mvhd v1 and fragmented MP4 mehd", async () => {
    const ftyp = box32("ftyp", Buffer.from("mp42\0\0\0\0mp42"));
    const v1File = join(box.media, "v1.m4v");
    await writeFile(v1File, Buffer.concat([ftyp, box32("moov", mvhdV1(1000, 0, 92_300))]));
    expect(await readVideoDuration(v1File)).toBe(92.3);

    const fragFile = join(box.media, "frag.mp4");
    const fragMoov = box32("moov", Buffer.concat([mvhdV0(1000, 0), box32("mvex", mehdV0(42_500))]));
    await writeFile(fragFile, Buffer.concat([ftyp, fragMoov]));
    expect(await readVideoDuration(fragFile)).toBe(42.5);
  });

  it("reads duration from WebM Info (float32, float64, custom TimestampScale, and SeekHead)", async () => {
    const webm32 = join(box.media, "a.webm");
    await writeFile(webm32, minimalWebm(12340, 1_000_000, false));
    expect(await readVideoDuration(webm32)).toBe(12.3);

    const webm64 = join(box.media, "b.webm");
    await writeFile(webm64, minimalWebm(5000, 500_000, true));
    expect(await readVideoDuration(webm64)).toBe(2.5);

    // WebM with Info placed after a large Cluster, pointed to by SeekHead.
    const ebml = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], Buffer.from([0x42, 0x86, 0x81, 0x01]));
    const durBuf = Buffer.alloc(4);
    durBuf.writeFloatBE(8700, 0);
    const info = ebmlEl([0x15, 0x49, 0xa9, 0x66], ebmlEl([0x44, 0x89], durBuf));
    const cluster = ebmlEl([0x1f, 0x43, 0xb6, 0x75], Buffer.alloc(1024));
    // Build a SeekHead pointing to Info right after SeekHead + Cluster.
    const makeSeekHead = (pos: number) => {
      const posBuf = Buffer.alloc(2);
      posBuf.writeUInt16BE(pos, 0);
      const seek = ebmlEl(
        [0x4d, 0xbb],
        Buffer.concat([ebmlEl([0x53, 0xab], Buffer.from([0x15, 0x49, 0xa9, 0x66])), ebmlEl([0x53, 0xac], posBuf)]),
      );
      return ebmlEl([0x11, 0x4d, 0x9b, 0x74], seek);
    };
    const probeSeekHead = makeSeekHead(0);
    const seekHead = makeSeekHead(probeSeekHead.length + cluster.length);
    const seg = Buffer.concat([Buffer.from([0x18, 0x53, 0x80, 0x67]), vint(seekHead.length + cluster.length + info.length), seekHead, cluster, info]);
    const tailWebm = join(box.media, "tail.webm");
    await writeFile(tailWebm, Buffer.concat([ebml, seg]));
    expect(await readVideoDuration(tailWebm)).toBe(8.7);
  });

  it("returns null for non-video or corrupt files", async () => {
    const bad = join(box.media, "corrupt.mp4");
    await writeFile(bad, Buffer.from("not a video at all"));
    expect(await readVideoDuration(bad)).toBeNull();
  });
});

describe("mobile offline index video duration pipeline", () => {
  it("populates video durations automatically from headers and invalidates snapshot when recordDuration updates", async () => {
    const ftyp = box32("ftyp", Buffer.from("isom\0\0\x02\0isom"));
    const mp4 = Buffer.concat([ftyp, box32("moov", mvhdV0(1000, 19_600))]);
    await put(box.media, "vidacct/archive.sqlite3", "");
    await put(box.media, "vidacct/Video/1_1.mp4", mp4);
    await put(box.media, "vidacct/Video/2_1.mp4", Buffer.from("opaque-headerless-clip"));

    const first = await buildOfflineIndex();
    expect(first.notModified).toBe(false);
    if (first.notModified) throw new Error("expected payload");
    const byName = new Map(first.payload.files.map((file) => [file.filename, file]));
    expect(byName.get("1_1.mp4")?.duration).toBe(19.6);
    expect(byName.get("2_1.mp4")?.duration).toBeUndefined();

    // When ffmpeg/browser later reports duration for 2_1.mp4, mediaIndexVersion bumps and the next index returns it.
    const beforeVersion = mediaIndexVersion();
    const { folders } = await readTree(join(box.media, "vidacct"));
    const videoDir = folders.find((folder) => folder.prefix === "Video/")!;
    const opaque = videoDir.files.find((file) => file.name === "2_1.mp4")!;
    await recordDuration(videoDir.dir, opaque, 7.2);
    expect(mediaIndexVersion()).toBeGreaterThan(beforeVersion);

    const second = await buildOfflineIndex({ since: first.payload.version });
    expect(second.notModified).toBe(false);
    if (second.notModified) throw new Error("expected incremental payload");
    expect(second.payload.incremental).toBe(true);
    expect(second.payload.files).toEqual([
      expect.objectContaining({ filename: "2_1.mp4", duration: 7.2 }),
    ]);

    // Calling completeVideoDurations again does not lose existing durations.
    const meta = await completeVideoDurations(videoDir.dir, videoDir.files);
    expect(meta.durations).toEqual({ "1_1.mp4": 19.6, "2_1.mp4": 7.2 });
  });
});
