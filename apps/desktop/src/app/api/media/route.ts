import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { mediaAnswer } from "@/server/media-response";
import type { MediaBody } from "@/server/media-response";

export const dynamic = "force-dynamic";

function webBody(body: MediaBody): BodyInit | null {
  if (body === null) return null;
  if (body.kind === "bytes") return new Uint8Array(body.bytes);
  if (body.kind === "stream") return body.stream;
  return Readable.toWeb(createReadStream(body.path, { start: body.start, end: body.end })) as ReadableStream;
}

export async function GET(request: Request): Promise<Response> {
  const { status, headers, body } = await mediaAnswer(new URL(request.url).searchParams, {
    range: request.headers.get("range"),
    ifNoneMatch: request.headers.get("if-none-match"),
  });
  return new Response(webBody(body), { status, headers });
}
