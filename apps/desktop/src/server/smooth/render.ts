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
import { aiWorker } from "@/server/smooth/ai-runtime";
import { colourOf, decodeArgs, encodeArgs, helperArgs, helperOf, spanOf } from "@/server/smooth/stream";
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
  onStage: (text: string) => void;
}

export interface Render {
  /** Resolves once the file is whole; rejects with a message fit to show. */
  done: Promise<void>;
  stop: () => void;
}

const LOG_KEPT = 8000;

function run(exe: string, args: string[], env: NodeJS.ProcessEnv, read: (line: string) => void, explain: (log: string) => string): Render {
  const child: ChildProcessByStdio<null, null, Readable> = spawn(/*turbopackIgnore: true*/ exe, args, {
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
    env,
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
        reject(new Error(explain(log)));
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
    process.env,
    (line) => {
      const time = /^out_time_us=(\d+)/.exec(line);
      if (time) request.onProgress(Math.min(1, Number(time[1]) / 1_000_000 / plan.duration));
    },
    () => `${ENGINE_LABELS[settings.engine]} couldn't finish this video.`,
  );
}

/** RIFE or EMA-VFI, on the NVIDIA card. */
export function renderAi(request: RenderRequest): Render {
  const { ffmpeg, file, out, plan, settings, codec } = request;
  const span = spanOf(plan, 0);
  const worker = aiWorker();
  const sourceFps = plan.source.num / plan.source.den;
  const args = [
    "-I", worker.script,
    "--engine", settings.engine,
    "--model", settings.engine === "rife" ? settings.rifeModel : settings.emaModel,
    "--code", join(worker.dir, "code"),
    "--models", join(worker.dir, "models"),
    "--engines", join(worker.dir, "engines"),
    "--size", `${plan.width}x${plan.height}`,
    "--fps", `${plan.source.num}/${plan.source.den}`,
    "--out-fps", `${plan.output.num}/${plan.output.den}`,
    "--frames", String(Math.max(1, Math.round(plan.duration * sourceFps))),
    "--matrix", colourOf(plan),
    "--cut", String(settings.cut),
    ...(settings.engine === "rife" && settings.rifeHalfMotion ? ["--half"] : []),
    ...(settings.engine === "ema" && settings.emaTwice ? ["--twice"] : []),
    ...(settings.tensorrt ? ["--trt"] : []),
    "--", ffmpeg, ...decodeArgs(file, plan, span),
    // The worker counts the frames itself.
    "--encode", ...encodeArgs(file, plan, span, codec, { to: out, report: false }),
  ];
  return run(
    worker.python,
    args,
    { ...process.env, PYTHONWARNINGS: "ignore" },
    (line) => {
      const progress = /^progress (\d+) (\d+)$/.exec(line);
      if (progress) request.onProgress(Math.min(1, Number(progress[1]) / Number(progress[2])));
      const stage = /^stage (.+)$/.exec(line);
      if (stage) request.onStage(stage[1]!);
    },
    (log) => {
      if (/^error memory$/m.test(log)) return "Not enough graphics memory. Try a smaller picture size or a lighter model.";
      if (/^error no NVIDIA card/m.test(log)) return "No NVIDIA card was found.";
      return "The engine couldn't finish this video.";
    },
  );
}
