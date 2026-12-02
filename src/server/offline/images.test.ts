import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OFFLINE_QUALITY_SPECS } from "@/lib/offline";
import { blockSsim, KEEP_RATIO, prepareImage } from "@/server/offline/images";

const high = OFFLINE_QUALITY_SPECS.high;
const compact = OFFLINE_QUALITY_SPECS.compact;

let sandbox = "";

/** A smooth, photo-like picture with some texture, so it is big as a PNG and small as AVIF. */
async function photo(path: string, width: number, height: number, format: "png" | "jpeg" = "png"): Promise<number> {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const grain = ((x * 7919 + y * 104729) % 13) - 6;
      data[i] = Math.max(0, Math.min(255, 60 + (x / width) * 150 + grain));
      data[i + 1] = Math.max(0, Math.min(255, 90 + (y / height) * 120 + grain));
      data[i + 2] = Math.max(0, Math.min(255, 140 + Math.sin(x / 90) * 40 + Math.cos(y / 70) * 30 + grain));
    }
  }
  const image = sharp(data, { raw: { width, height, channels: 3 } });
  const info = await (format === "png" ? image.png({ compressionLevel: 3 }) : image.jpeg({ quality: 95 })).toFile(path);
  return info.size;
}

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-images-"));
});

afterAll(async () => {
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

describe("blockSsim", () => {
  const flat = (value: number, width = 32, height = 32) => new Uint8Array(width * height).fill(value);

  it("is 1 for identical pictures and lower for a different one", () => {
    const a = new Uint8Array(32 * 32).map((_, i) => (i * 37) % 251);
    expect(blockSsim(a, a, 32, 32)).toBeCloseTo(1, 6);
    const b = new Uint8Array(32 * 32).map((_, i) => (i * 11) % 241);
    expect(blockSsim(a, b, 32, 32)).toBeLessThan(0.6);
  });

  it("falls with the amount of damage", () => {
    const base = new Uint8Array(64 * 64).map((_, i) => 100 + ((i % 64) + Math.floor(i / 64)));
    const light = base.map((value, i) => value + ((i * 7) % 5) - 2);
    const heavy = base.map((value, i) => value + ((i * 7) % 61) - 30);
    expect(blockSsim(base, light, 64, 64)).toBeGreaterThan(blockSsim(base, heavy, 64, 64));
  });

  it("notices a change of brightness", () => {
    expect(blockSsim(flat(100), flat(160), 32, 32)).toBeLessThan(0.9);
  });

  it("calls a picture smaller than one block identical, rather than dividing by nothing", () => {
    expect(blockSsim(flat(10, 4, 4), flat(200, 4, 4), 4, 4)).toBe(1);
  });
});

describe("prepareImage", () => {
  it("serves a tiny picture as it is", async () => {
    const path = join(sandbox, "tiny.png");
    const size = await photo(path, 40, 40);
    expect(size).toBeLessThan(48 * 1024);
    expect(await prepareImage(path, size, high)).toEqual({ kind: "pass", contentType: "image/png" });
  });

  it("makes an AVIF that is much smaller than a large PNG and stays close to it", async () => {
    const path = join(sandbox, "big.png");
    const size = await photo(path, 1600, 1000);
    const result = await prepareImage(path, size, high);
    expect(result?.kind).toBe("file");
    if (result?.kind !== "file") return;
    expect(result.ext).toBe("avif");
    expect(result.bytes.length).toBeLessThan(size * KEEP_RATIO);
    expect(result.ssim).toBeGreaterThanOrEqual(high.ssimFloor);
    const meta = await sharp(result.bytes).metadata();
    expect(meta.format).toBe("heif");
    expect([meta.width, meta.height]).toEqual([1600, 1000]);
  });

  it("resizes to the quality's long edge and never enlarges", async () => {
    const path = join(sandbox, "huge.jpg");
    const size = await photo(path, 4200, 2800, "jpeg");
    const result = await prepareImage(path, size, compact);
    expect(result?.kind).toBe("file");
    if (result?.kind !== "file") return;
    expect(Math.max(result.width, result.height)).toBe(compact.imageMaxEdge);
    expect(result.width / result.height).toBeCloseTo(1.5, 2);
    const small = join(sandbox, "small.jpg");
    const smallSize = await photo(small, 800, 500, "jpeg");
    const kept = await prepareImage(small, smallSize, high);
    if (kept?.kind === "file") expect(Math.max(kept.width, kept.height)).toBeLessThanOrEqual(800);
  });

  it("applies the camera's rotation before measuring", async () => {
    const path = join(sandbox, "rotated.jpg");
    await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#4477aa" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toFile(path);
    const result = await prepareImage(path, 200_000, compact);
    expect(result?.kind).toBe("file");
    if (result?.kind !== "file") return;
    expect(result.height).toBeGreaterThan(result.width);
    expect(Math.max(result.width, result.height)).toBe(compact.imageMaxEdge);
  });

  it("serves a picture as it is when re-encoding would barely shrink it", async () => {
    const path = join(sandbox, "dense.jpg");
    // Noise keeps an AVIF large, so the original only needs to be a little smaller to be the better copy.
    const width = 700;
    const height = 700;
    const data = Buffer.alloc(width * height * 3);
    let seed = 7;
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      data[i] = seed >> 16;
    }
    const info = await sharp(data, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toFile(path);
    const first = await prepareImage(path, info.size, high);
    expect(first?.kind).toBe("file");
    if (first?.kind !== "file") return;
    expect(first.bytes.length).toBeGreaterThan(48 * 1024);

    const nearlyAsBig = Math.round(first.bytes.length * 1.05);
    expect(await prepareImage(path, nearlyAsBig, high)).toEqual({ kind: "pass", contentType: "image/jpeg" });
  });

  it("serves an animated picture as it is, so it keeps moving", async () => {
    const path = join(sandbox, "anim.webp");
    const png = (color: string) => sharp({ create: { width: 300, height: 300, channels: 3, background: color } }).png().toBuffer();
    const frames = await Promise.all(["#f00", "#0f0", "#00f"].map(png));
    const animated = await sharp(frames, { join: { animated: true } })
      .webp({ loop: 0, delay: [100, 100, 100] })
      .toBuffer();
    await writeFile(path, animated);
    expect((await sharp(animated).metadata()).pages).toBe(3);
    expect(await prepareImage(path, animated.length, high)).toEqual({ kind: "pass", contentType: "image/webp" });
  });

  it("returns null when sharp is not available", async () => {
    expect(await prepareImage(join(sandbox, "tiny.png"), 10, high, async () => null)).toBeNull();
  });

  it("throws for a file that is not a picture, which the engine counts as a failure", async () => {
    const path = join(sandbox, "bad.png");
    await writeFile(path, "not an image");
    await expect(prepareImage(path, 12, high)).rejects.toThrow();
  });
});
