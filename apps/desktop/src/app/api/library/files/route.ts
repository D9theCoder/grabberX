import { OWN_PART_BYTES } from "@grabberx/shared/lib/own-files";
import { isAllowedOrigin } from "@/server/hosts";
import { dropOwnFile, receiveOwnFile } from "@/server/own-files";

export const dynamic = "force-dynamic";

const foreign = () => Response.json({ ok: false, error: "That request didn't come from this app." }, { status: 403 });

/** The body, or null once it is over `max`: what is over it is never held in memory. */
async function bodyOf(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) {
    await request.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!request.body) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
}

/** One part of a photo or video the user adds. The phone gateway does not forward this route. */
export async function POST(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request.headers.get("origin"))) return foreign();
  const body = await bodyOf(request, OWN_PART_BYTES);
  if (body === null) return Response.json({ ok: false, status: 413, error: "That part was too large." }, { status: 413 });
  const answer = await receiveOwnFile(new URL(request.url).searchParams, body);
  return Response.json(answer, { status: answer.ok ? 200 : answer.status });
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request.headers.get("origin"))) return foreign();
  await dropOwnFile(new URL(request.url).searchParams);
  return Response.json({ ok: true });
}
