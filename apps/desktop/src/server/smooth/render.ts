import "server-only";
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { setPriority, constants as osConstants } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { ENGINE_LABELS } from "@grabberx/shared/lib/interpolation";
import type { InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import { killTree } from "@/server/offline/ffmpeg";
import type { VideoCodec } from "@/server/offline/ffmpeg";
import { decodeArgs, encodeArgs, helperArgs, helperOf, spanOf } from "@/server/smooth/stream";
import type { SmoothPlan } from "@/server/smooth/stream";

/** A whole video smoothed into a file, for the cache. */

export interface RenderRequest {
  ffmpeg: string;
  file: string;
  out: string;
  plan: SmoothPlan;
  settings: InterpolationSettings;
  codec: VideoCodec;
  onProgress: (done: number) => void;
}

export interface Render {
  /** Resolves once the file is whole; rejects with a message fit to show. */
  done: Promise<void>;
  stop: () => void;
}

const LOG_KEPT = 8000;

function run(exe: string, args: string[], read: (line: string) => void, failure: string): Render {
  const child: ChildProcessByStdio<null, null, Readable> = spawn(/*turbopackIgnore: true*/ exe, args, {
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (child.pid !== undefined) {
    try {
      // The video being watched and the rest of the PC come first.
      setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // The process may have exited already.
    }
  }
  let log = "";
  let pending = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    log = (log + text).slice(-LOG_KEPT);
    const lines = (pending + text).split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) read(line);
  });
  let stopped = false;
  const done = new Promise<void>((resolve, reject) => {
    child.once("error", (error) => reject(new Error(error.message)));
    child.once("close", (code) => {
      if (stopped) reject(new Error("Stopped."));
      else if (code === 0) resolve();
      else {
        console.error(`grabberX: smoothing a video failed (${code}).\n${log}`);
        reject(new Error(failure));
      }
    });
  });
  return {
    done,
    stop: () => {
      stopped = true;
      if (child.exitCode === null) killTree(child);
    },
  };
}

/** open-svpflow or LSFG, run to the end instead of as fast as a player reads. */
export function renderLive(libs: string, request: RenderRequest): Render {
  const { ffmpeg, file, out, plan, settings, codec } = request;
  const span = spanOf(plan, 0);
  const args = [
    ...helperArgs(libs, plan, span, settings),
    "--", ffmpeg, ...decodeArgs(file, plan, span),
    "--encode", ...encodeArgs(file, plan, span, codec, { to: out, report: true }),
  ];
  return run(
    join(libs, helperOf(settings)),
    args,
    (line) => {
      const time = /^out_time_us=(\d+)/.exec(line);
      if (time) request.onProgress(Math.min(1, Number(time[1]) / 1_000_000 / plan.duration));
    },
    `${ENGINE_LABELS[settings.engine]} couldn't finish this video.`,
  );
}
