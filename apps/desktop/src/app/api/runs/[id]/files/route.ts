import { folderNameFor } from "@grabberx/shared/lib/sites";
import { listAccountMedia } from "@/server/gallery-media";
import { getRunLive } from "@/server/history";
import { isValidRunId } from "@/server/store";

export const dynamic = "force-dynamic";

const SHOWN = 24;

/** The newest files a run has saved, for the pictures under the Download page's progress. */
export async function GET(_request: Request, { params }: RouteContext<"/api/runs/[id]/files">): Promise<Response> {
  const { id } = await params;
  const run = isValidRunId(id) ? await getRunLive(id) : undefined;
  if (!run) return new Response("Unknown run.", { status: 404 });
  const since = run.startedAt ? Date.parse(run.startedAt) - 1000 : Infinity;
  const folder = folderNameFor(run.spec);
  // A run that has not written its first file has no folder yet.
  const items = await listAccountMedia(folder, true).catch(() => []);
  const saved = items
    .filter((item) => item.addedAt >= since)
    .sort((a, b) => b.addedAt - a.addedAt)
    .slice(0, SHOWN);
  return Response.json({ folder, items: saved }, { headers: { "cache-control": "no-store" } });
}
