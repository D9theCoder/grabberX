import "server-only";
import type { OfflineQualitySpec } from "@grabberx/shared/lib/offline";

type Sharp = typeof import("sharp").default;

let sharpModule: Promise<Sharp | null> | null = null;

export function loadSharp(): Promise<Sharp | null> {
  sharpModule ??= import("sharp")
    .then((module) => {
      module.default.cache(false);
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
const VIEWABLE = new Set(["jpeg", "png", "webp"]);

const PASS_TYPES: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

export type ImageResult =
  | { kind: "pass"; contentType: string }
  | { kind: "file"; bytes: Buffer; ext: "avif" | "webp"; contentType: string; width: number; height: number; ssim: number };

/**
 * Mean structural similarity of two 8-bit grayscale pictures of the same size, over 8x8 blocks.
 * 1 means identical. It is a relative measure: it tells a clean encode from a damaged one, not how a person rates it.
 */
export function blockSsim(a: Uint8Array, b: Uint8Array, width: number, height: number): number {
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

async function lumaAt(sharp: Sharp, input: Buffer, raw: { width: number; height: number; channels: 1 | 2 | 3 | 4 } | null, width: number, height: number): Promise<Buffer> {
  const pipeline = raw ? sharp(input, { raw }) : sharp(input, { failOn: "none" });
  return pipeline.resize(width, height, { fit: "fill" }).flatten({ background: "#808080" }).grayscale().raw().toBuffer();
}

/**
 * Decides how the phone gets one picture.
 * - A small picture, or one a re-encode would barely shrink, is served as it is.
 * - Anything else is resized to the quality's long edge (never enlarged) and encoded as AVIF at that quality. If the
 *   result strays from the picture by more than the quality's floor it is encoded once more at a higher setting.
 * Returns null only when sharp is not available.
 */
export async function prepareImage(
  sourcePath: string,
  sourceSize: number,
  spec: OfflineQualitySpec,
  getSharp: () => Promise<Sharp | null> = loadSharp,
): Promise<ImageResult | null> {
  const sharp = await getSharp();
  if (!sharp) return null;

  const meta = await sharp(sourcePath, { failOn: "none" }).metadata();
  const swapped = meta.orientation !== undefined && meta.orientation >= 5 && meta.orientation <= 8;
  const width = (swapped ? meta.height : meta.width) ?? 0;
  const height = (swapped ? meta.width : meta.height) ?? 0;
  const viewable = meta.format !== undefined && VIEWABLE.has(meta.format);
  const passType = meta.format ? PASS_TYPES[meta.format] : undefined;
  const longEdge = Math.max(width, height);
  const needsResize = longEdge > spec.imageMaxEdge;

  if (viewable && passType && (meta.pages ?? 1) > 1) return { kind: "pass", contentType: passType };
  if (viewable && passType && !needsResize && sourceSize <= TINY_BYTES) return { kind: "pass", contentType: passType };

  const scale = needsResize ? spec.imageMaxEdge / longEdge : 1;
  const decoded = await sharp(sourcePath, { failOn: "none" })
    .rotate()
    .resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { width: decoded.info.width, height: decoded.info.height, channels: decoded.info.channels as 1 | 2 | 3 | 4 };

  const evalScale = Math.min(1, EVAL_EDGE / Math.max(raw.width, raw.height));
  const evalWidth = Math.max(8, Math.round(raw.width * evalScale));
  const evalHeight = Math.max(8, Math.round(raw.height * evalScale));
  const reference = await lumaAt(sharp, decoded.data, raw, evalWidth, evalHeight);

  const encodeAvif = (quality: number) => sharp(decoded.data, { raw }).avif({ quality, effort: 3, chromaSubsampling: "4:2:0" }).toBuffer();

  let output: Buffer | null = null;
  let ssim = 0;
  let quality = spec.avifQuality;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      output = await encodeAvif(quality);
      ssim = blockSsim(reference, await lumaAt(sharp, output, null, evalWidth, evalHeight), evalWidth, evalHeight);
      if (ssim >= spec.ssimFloor || quality >= MAX_AVIF_QUALITY) break;
      quality = Math.min(MAX_AVIF_QUALITY, quality + RETRY_QUALITY_STEP);
    }
  } catch {
    output = null;
  }

  if (output !== null && ssim >= spec.ssimFloor) {
    if (viewable && passType && !needsResize && output.length > sourceSize * KEEP_RATIO) return { kind: "pass", contentType: passType };
    return { kind: "file", bytes: output, ext: "avif", contentType: "image/avif", width: raw.width, height: raw.height, ssim };
  }

  // AVIF was unavailable or still too lossy: the original is the safe copy when the browser can show it as it is.
  if (viewable && passType && !needsResize) return { kind: "pass", contentType: passType };
  const webp = await sharp(decoded.data, { raw }).webp({ quality: 88, effort: 4 }).toBuffer();
  return { kind: "file", bytes: webp, ext: "webp", contentType: "image/webp", width: raw.width, height: raw.height, ssim };
}
