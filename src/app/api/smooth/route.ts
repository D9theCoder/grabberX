import { Readable } from "node:stream";
import { isLiveEngine } from "@grabberx/shared/lib/interpolation";
import { aiEngineReady } from "@/server/smooth/ai-runtime";
import { findCopy, getCacheSettings } from "@/server/smooth/cache";
import { jobItem } from "@/server/smooth/jobs";
import { openLiveSmooth } from "@/server/smooth/live";
import { describeSmooth } from "@/server/smooth/request";
import { screenRateOf, speedOf } from "@/server/smooth/screen";
import { toolsDirFor } from "@/server/smooth/stream";

export const dynamic = "force-dynamic";

function fail(error: string, status: number): Response {
  return Response.json({ ok: false, error }, { status });
}

/**
 * `?info=1` says whether a video can be smoothed and whether a saved copy of it exists; without it, the answer is the
 * smoothed video itself, made while it is read, from `start` seconds on. `screen` is the refresh rate to match, and
 * `speed` the playback speed.
 * Closing the request stops the work.
 */
export async function GET(request: Request): Promise<Response> {
  // Another site's page must not be able to set the graphics card to work.
  const from = request.headers.get("sec-fetch-site");
  if (from !== null && from !== "same-origin" && from !== "none") return fail("That request didn't come from this app.", 403);

  const params = new URL(request.url).searchParams;
  const described = await describeSmooth(params.get("account") ?? "", params.get("path") ?? "", screenRateOf(params.get("screen")), true, speedOf(params.get("speed")));
  if (described.kind === "error") return fail(described.error, described.status);

  const info = params.get("info") === "1";
  const { settings, followsSpeed } = described;
  const followsScreen = settings.target === "screen";
  if (described.kind === "unneeded") return info ? Response.json({ ok: true, needed: false, followsScreen, followsSpeed }) : fail("That video doesn't need smoothing.", 409);

  const { work } = described;
  const copy = await findCopy(work.base, work.fps, followsScreen && work.plan.speed === 1);
  if (info) {
    return Response.json({
      ok: true,
      needed: true,
      followsScreen,
      followsSpeed,
      duration: work.plan.duration,
      hasAudio: work.plan.hasAudio,
      saved: copy ? `/api/smooth/file?key=${copy.key}` : null,
      ai: copy || isLiveEngine(settings.engine) ? null : { ready: aiEngineReady(), item: jobItem(work.key) },
    });
  }
  if (!isLiveEngine(settings.engine)) return fail("That video has to be processed first.", 409);
  const libs = toolsDirFor(work.settings);
  if (libs === null) return fail("Smooth motion isn't available in this build.", 501);

  const cache = await getCacheSettings();
  const keep = !copy && cache.keep && (work.plan.speed === 1 || cache.keepSpeeds);
  let live: Awaited<ReturnType<typeof openLiveSmooth>>;
  try {
    live = await openLiveSmooth(libs, work, Number(params.get("start")) || 0, keep, request.signal);
  } catch (error) {
    console.error("grabberX: smooth motion didn't start.", error);
    return fail("Smooth motion couldn't run on this video.", 500);
  }
  if (live === null) return new Response(null, { status: 499 });
  return new Response(Readable.toWeb(live.body) as ReadableStream, {
    headers: { "Content-Type": "video/mp4", "Cache-Control": "no-store", "X-Smooth-Start": live.start.toFixed(6) },
  });
}
