import { isAllowedOrigin } from "@/server/hosts";
import { dropOwnFile, receiveOwnFile } from "@/server/own-files";

export const dynamic = "force-dynamic";

const foreign = () => Response.json({ ok: false, error: "That request didn't come from this app." }, { status: 403 });

/** One part of a photo or video the user adds. The phone gateway does not forward this route. */
export async function POST(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request.headers.get("origin"))) return foreign();
  const answer = await receiveOwnFile(new URL(request.url).searchParams, new Uint8Array(await request.arrayBuffer()));
  return Response.json(answer, { status: answer.ok ? 200 : answer.status });
}

export async function DELETE(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request.headers.get("origin"))) return foreign();
  await dropOwnFile(new URL(request.url).searchParams);
  return Response.json({ ok: true });
}
