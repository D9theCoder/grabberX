import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { downloadName } from "@grabberx/shared/lib/smooth-cache";
import { parseRange } from "@/server/media";
import { copyPath, isCopyKey, readCopy, touchCopy } from "@/server/smooth/cache";

export const dynamic = "force-dynamic";

/** A saved smoothed video, in ranges so the player can seek. `download=1` hands it over as a file to keep. */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const key = params.get("key") ?? "";
  if (!isCopyKey(key)) return new Response(null, { status: 400 });
  const path = copyPath(key);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return new Response(null, { status: 404 });

  const range = parseRange(request.headers.get("range"), info.size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { "content-range": `bytes */${info.size}` } });
  const copy = params.get("download") === "1" ? await readCopy(key) : null;
  void touchCopy(key).catch(() => {});
  const { start, end } = range ?? { start: 0, end: info.size - 1 };
  return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
    status: range ? 206 : 200,
    headers: {
      "content-type": "video/mp4",
      "accept-ranges": "bytes",
      "content-length": String(end - start + 1),
      // The same key can be made again after it expires, with another file behind it.
      "cache-control": "no-store",
      ...(copy ? { "content-disposition": `attachment; filename="${downloadName(copy.path, copy.madeWith)}"` } : {}),
      ...(range ? { "content-range": `bytes ${start}-${end}/${info.size}` } : {}),
    },
  });
}
