import "server-only";
import type { Readable } from "node:stream";
import { keepStream } from "@/server/smooth/jobs";
import type { Work } from "@/server/smooth/jobs";
import { spanOf, startStream } from "@/server/smooth/stream";

/**
 * The smoothed video from `from` seconds on, made while it is read; `keep` saves it as it goes. Destroying `body` or
 * aborting `signal` stops the work. Null when `signal` aborted before there was anything to give.
 */
export async function openLiveSmooth(
  libs: string,
  work: Work,
  from: number,
  keep: boolean,
  signal: AbortSignal,
  finishInBackground = true,
): Promise<{ body: Readable; start: number } | null> {
  if (signal.aborted) return null;
  const span = spanOf(work.plan, from);
  const stream = await startStream(work.ffmpeg, libs, work.file, work.plan, span, work.settings, work.codec);
  if (signal.aborted) {
    stream.stop();
    return null;
  }
  signal.addEventListener("abort", stream.stop, { once: true });
  stream.body.once("end", () => {
    const errors = stream.errors();
    if (errors && process.env.NODE_ENV !== "production") console.log(`smooth: ${errors}`);
  });
  const body = keep ? keepStream(stream, work, span.startOutput === 0, finishInBackground) : stream.body;
  body.once("close", () => {
    if (!body.readableEnded) stream.stop();
  });
  return { body, start: span.start };
}
