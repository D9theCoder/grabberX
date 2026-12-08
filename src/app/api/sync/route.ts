import { parseSyncScope } from "@/lib/refresh";
import { pageVersion } from "@/server/page-version";
import { runQueue } from "@/server/run-queue";

export const dynamic = "force-dynamic";

/** Whether an open desktop page is still current. The phone gateway does not forward this route. */
export async function GET(request: Request): Promise<Response> {
  const scope = parseSyncScope(new URL(request.url).searchParams.get("scope"));
  if (!scope) return new Response("Unknown scope.", { status: 400 });
  const version = await pageVersion(scope);
  return Response.json({ version, busy: runQueue.list().length > 0 }, { headers: { "cache-control": "no-store" } });
}
