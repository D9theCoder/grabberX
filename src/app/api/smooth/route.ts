import { Readable } from "node:stream";
import { aiEngineReady } from "@/server/smooth/ai-runtime";
import { findCopy, getCacheSettings } from "@/server/smooth/cache";
import { jobItem, keepStream } from "@/server/smooth/jobs";
import { describeSmooth } from "@/server/smooth/request";
import { screenRateOf, speedOf } from "@/server/smooth/screen";
import { smoothToolsDir, spanOf, startStream } from "@/server/smooth/stream";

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
      ai: copy || settings.engine === "svpflow" ? null : { ready: aiEngineReady(), item: jobItem(work.key) },
    });
  }
  if (settings.engine !== "svpflow") return fail("That video has to be processed first.", 409);
  const libs = smoothToolsDir();
  if (libs === null) return fail("Smooth motion isn't available in this build.", 501);

  if (request.signal.aborted) return new Response(null, { status: 499 });
  const span = spanOf(work.plan, Number(params.get("start")) || 0);
  let stream: Awaited<ReturnType<typeof startStream>>;
  try {
    stream = await startStream(work.ffmpeg, libs, work.file, work.plan, span, settings, work.codec);
  } catch (error) {
    console.error("grabberX: smooth motion didn't start.", error);
    return fail("Smooth motion couldn't run on this video.", 500);
  }
  if (request.signal.aborted) {
    stream.stop();
    return new Response(null, { status: 499 });
  }
  request.signal.addEventListener("abort", stream.stop, { once: true });
  stream.body.once("end", () => {
    const errors = stream.errors();
    if (errors && process.env.NODE_ENV !== "production") console.log(`smooth: ${errors}`);
  });
  const cache = await getCacheSettings();
  if (request.signal.aborted) {
    stream.stop();
    return new Response(null, { status: 499 });
  }
  const keep = !copy && cache.keep && (work.plan.speed === 1 || cache.keepSpeeds);
  const body = keep ? keepStream(stream, work, span.startOutput === 0) : stream.body;
  body.once("close", () => {
    if (!body.readableEnded) stream.stop();
  });
  return new Response(Readable.toWeb(body) as ReadableStream, {
    headers: { "Content-Type": "video/mp4", "Cache-Control": "no-store", "X-Smooth-Start": span.start.toFixed(6) },
  });
}
