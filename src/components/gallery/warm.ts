/** Enough for the file on show and a few either side; more would hold hundreds of MB of decoded photos. */
const KEEP = 8;

const pool = new Map<string, HTMLImageElement>();

/** Loads and decodes a picture ahead of showing it, so the `<img>` that asks for it next paints at once. */
export function warmImage(src: string): void {
  let image = pool.get(src);
  if (image) {
    pool.delete(src);
  } else {
    image = new Image();
    image.decoding = "async";
    image.src = src;
    void image.decode?.().catch(() => {});
  }
  pool.set(src, image);
  if (pool.size > KEEP) pool.delete(pool.keys().next().value!);
}

export function isWarm(src: string): boolean {
  const image = pool.get(src);
  return !!image && image.complete && image.naturalWidth > 0;
}
