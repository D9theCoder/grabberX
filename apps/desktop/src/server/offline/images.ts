import "server-only";
import type { OfflineQualitySpec } from "@grabberx/shared/lib/offline";

export type Sharp = typeof import("sharp").default;

let sharpModule: Promise<Sharp | null> | null = null;

/** sharp ships native binaries, so a build may not be able to load it. */
export function loadSharp(): Promise<Sharp | null> {
  sharpModule ??= import("sharp")
    .then((module) => {
      // Cached files hold their handles, which on Windows blocks deleting them.
      module.default.cache(false);
      // Both settings are process-wide; this matches what the desktop grid's thumbnails ask for.
      module.default.concurrency(2);
      return module.default;
    })
    .catch(() => null);
  return sharpModule;
}

const TINY_BYTES = 48 * 1024;
/** A re-encode has to save at least this much, or the original is the better copy: it loses nothing. */
export const KEEP_RATIO = 0.85;
const EVAL_EDGE = 1024;
const RETRY_QUALITY_STEP = 8;
const MAX_AVIF_QUALITY = 80;

const PASS_TYPES: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

export type ImageResult =
  | { kind: "pass"; contentType: string }
  | { kind: "file"; bytes: Buffer; ext: "avif" | "webp"; contentType: string; width: number; height: number; ssim: number };

/**
 * Mean structural similarity of two 8-bit grayscale pictures of the same size, over 8x8 blocks.
 * 1 means identical. It is a relative measure: it tells a clean encode from a damaged one, not how a person rates it.
 */
function blockSsim(a: Uint8Array, b: Uint8Array, width: number, height: number): number {
  const c1 = 6.5025;
  const c2 = 58.5225;
  let total = 0;
  let blocks = 0;
  for (let y = 0; y + 8 <= height; y += 8) {
    for (let x = 0; x + 8 <= width; x += 8) {
      let meanA = 0;
      let meanB = 0;
      for (let j = 0; j < 8; j++) {
        const row = (y + j) * width + x;
        for (let i = 0; i < 8; i++) {
          meanA += a[row + i]!;
          meanB += b[row + i]!;
        }
      }
      meanA /= 64;
      meanB /= 64;
      let varA = 0;
      let varB = 0;
      let cov = 0;
      for (let j = 0; j < 8; j++) {
        const row = (y + j) * width + x;
        for (let i = 0; i < 8; i++) {
          const da = a[row + i]! - meanA;
          const db = b[row + i]! - meanB;
          varA += da * da;
          varB += db * db;
          cov += da * db;
        }
      }
      varA /= 63;
      varB /= 63;
      cov /= 63;
      total += ((2 * meanA * meanB + c1) * (2 * cov + c2)) / ((meanA * meanA + meanB * meanB + c1) * (varA + varB + c2));
      blocks += 1;
    }
  }
  return blocks === 0 ? 1 : total / blocks;
}

/**
 * Decides how the phone gets one picture.
 * - A small picture, or one a re-encode would barely shrink, is served as it is.
 * - Anything else is resized to the quality's long edge (never enlarged) and encoded as AVIF at that quality. If the
 *   result strays from the picture by more than the quality's floor it is encoded once more at a higher setting.
 * Returns null only when sharp is not available.
 */
export async function prepareImage(sourcePath: string, sourceSize: number, spec: OfflineQualitySpec): Promise<ImageResult | null> {
  const sharp = await loadSharp();
  if (!sharp) return null;

  const meta = await sharp(sourcePath, { failOn: "none" }).metadata();
  const swapped = meta.orientation !== undefined && meta.orientation >= 5 && meta.orientation <= 8;
  const width = (swapped ? meta.height : meta.width) ?? 0;
  const height = (swapped ? meta.width : meta.height) ?? 0;
  const passType = PASS_TYPES[meta.format ?? ""];
  const longEdge = Math.max(width, height);
  const needsResize = longEdge > spec.imageMaxEdge;
  /** Set when the phone can show the file as it is. */
  const original = passType ? ({ kind: "pass", contentType: passType } as const) : null;

  if (original && ((meta.pages ?? 1) > 1 || (!needsResize && sourceSize <= TINY_BYTES))) return original;

  const scale = needsResize ? spec.imageMaxEdge / longEdge : 1;
  const { data, info } = await sharp(sourcePath, { failOn: "none" })
    .rotate()
    .resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels as 1 | 2 | 3 | 4 };

  const evalScale = Math.min(1, EVAL_EDGE / Math.max(raw.width, raw.height));
  const evalWidth = Math.max(8, Math.round(raw.width * evalScale));
  const evalHeight = Math.max(8, Math.round(raw.height * evalScale));
  const lumaOf = (pipeline: ReturnType<Sharp>) =>
    pipeline.resize(evalWidth, evalHeight, { fit: "fill" }).flatten({ background: "#808080" }).grayscale().raw().toBuffer();
  const reference = await lumaOf(sharp(data, { raw }));

  let output: Buffer | null = null;
  let ssim = 0;
  let quality: number = spec.avifQuality;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      output = await sharp(data, { raw }).avif({ quality, effort: 3, chromaSubsampling: "4:2:0" }).toBuffer();
      ssim = blockSsim(reference, await lumaOf(sharp(output, { failOn: "none" })), evalWidth, evalHeight);
      if (ssim >= spec.ssimFloor || quality >= MAX_AVIF_QUALITY) break;
      quality = Math.min(MAX_AVIF_QUALITY, quality + RETRY_QUALITY_STEP);
    }
  } catch {
    output = null;
  }

  const size = { width: raw.width, height: raw.height, ssim };
  if (output !== null && ssim >= spec.ssimFloor) {
    if (original && !needsResize && output.length > sourceSize * KEEP_RATIO) return original;
    return { kind: "file", bytes: output, ext: "avif", contentType: "image/avif", ...size };
  }
  // AVIF was unavailable or still too lossy: the original is the safe copy when the browser can show it as it is.
  if (original && !needsResize) return original;
  const webp = await sharp(data, { raw }).webp({ quality: 88, effort: 4 }).toBuffer();
  return { kind: "file", bytes: webp, ext: "webp", contentType: "image/webp", ...size };
}
