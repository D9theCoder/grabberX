import "server-only";
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { engineOptions, lsfgQuality, needsInterpolation, outputFps, speedFps, workingSize } from "@grabberx/shared/lib/interpolation";
import type { Engine, InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import { devRoot } from "@/server/dev-root";
import { envSmooth, isPackaged } from "@/server/env";
import { detectGpuEncoder, killTree, probeVideo } from "@/server/offline/ffmpeg";
import type { VideoCodec, VideoProbe } from "@/server/offline/ffmpeg";
import { findLosslessDll, LSFG_HELPER, lsfgToolsDir } from "@/server/smooth/lsfg";
import { RIFE_HELPER, rifeCacheFile, rifeToolsDir } from "@/server/smooth/rife";

/** Frames decoded before the start, so the first smoothed frames have their neighbours. */
const LEAD_FRAMES = 3;
/** The one playing, the one about to take its place, and one a fast change of mind left closing. */
const MAX_STREAMS = 3;
const FRAGMENT_SECONDS = 0.25;
const HELPER = process.platform === "win32" ? "grabberx-smooth.exe" : "grabberx-smooth";

/** The folder with `grabberx-smooth` and open-svpflow's libraries, or null when this build has none. */
export function smoothToolsDir(): string | null {
  const dir = envSmooth() ?? (isPackaged() ? null : join(/*turbopackIgnore: true*/ devRoot(), "build", "svpflow", "bin"));
  return dir !== null && existsSync(join(/*turbopackIgnore: true*/ dir, HELPER)) ? dir : null;
}

type Rate = { num: number; den: number };

/** 29.97 and friends are exact fractions; a long video drifts if they are rounded. */
export function rateOf(fps: number): Rate {
  const ntsc = Math.round(fps * 1.001);
  if (Math.abs(fps - Math.round(fps)) > 0.005 && Math.abs(fps - ntsc / 1.001) < 0.005) return { num: ntsc * 1000, den: 1001 };
  return Math.abs(fps - Math.round(fps)) < 0.005 ? { num: Math.round(fps), den: 1 } : { num: Math.round(fps * 1000), den: 1000 };
}

export interface SmoothPlan {
  /** The size the video is smoothed at, which `scaled` says is smaller than its own. */
  width: number;
  height: number;
  scaled: boolean;
  duration: number;
  source: Rate;
  output: Rate;
  /** The playback speed the output rate was made for; 1 for any stream that doesn't match the speed. */
  speed: number;
  hasAudio: boolean;
}

/** Null when the video needs nothing, or can't be read. */
export function planOf(probe: VideoProbe, settings: InterpolationSettings, screenFps = 60, speed = 1, maxFps?: number): SmoothPlan | null {
  const { fps, durationSec } = probe;
  if (fps === null || fps <= 0 || durationSec === null || durationSec <= 0) return null;
  const source = rateOf(fps);
  let output: Rate;
  if (speed === 1) {
    if (!needsInterpolation(settings, fps, screenFps)) return null;
    output = settings.target === "x2" ? { num: source.num * 2, den: source.den } : rateOf(outputFps(settings, fps, screenFps));
  } else {
    const wanted = speedFps(settings, fps, screenFps, speed, maxFps);
    if (wanted === null) return null;
    output = rateOf(wanted);
  }
  return { ...workingSize(settings.size, probe.width, probe.height), duration: durationSec, source, output, speed, hasAudio: probe.audio !== null };
}

export interface Span {
  /** Where the stream begins, on the video's own clock. */
  start: number;
  firstInput: number;
  startOutput: number;
  frames: number;
}

export function spanOf(plan: SmoothPlan, from: number): Span {
  const sourceFps = plan.source.num / plan.source.den;
  const outFps = plan.output.num / plan.output.den;
  const frames = Math.max(1, Math.round(plan.duration * sourceFps));
  const at = Math.min(Math.max(0, from), Math.max(0, plan.duration - 1 / sourceFps));
  const startOutput = Math.floor(at * outFps);
  const start = startOutput / outFps;
  return { start, startOutput, firstInput: Math.max(0, Math.floor(start * sourceFps) - LEAD_FRAMES), frames };
}

export function decodeArgs(file: string, plan: SmoothPlan, span: Span): string[] {
  const seek = span.firstInput > 0 ? ["-ss", ((span.firstInput * plan.source.den) / plan.source.num).toFixed(6)] : [];
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    ...seek,
    "-i", file,
    "-map", "0:v:0",
    "-vf", `fps=${plan.source.num}/${plan.source.den},${plan.scaled ? "scale" : "crop"}=${plan.width}:${plan.height}${plan.scaled ? "" : ":0:0"},format=yuv420p`,
    "-f", "rawvideo", "-",
  ];
}

/** Raw frames carry no colour tags, and a player guesses them from the size. */
export function colourOf(plan: Pick<SmoothPlan, "height">): "bt709" | "smpte170m" {
  return plan.height >= 720 ? "bt709" : "smpte170m";
}

/** A finished file to keep, and whether ffmpeg should say how far it has got. */
export interface SaveTo {
  to: string;
  report: boolean;
}

/** With `save`, the output is a file; without it, a stream to play while it is made. */
export function encodeArgs(file: string, plan: SmoothPlan, span: Span, codec: VideoCodec, save?: SaveTo): string[] {
  const fps = plan.output.num / plan.output.den;
  const colour = colourOf(plan);
  // Grainy video at a fixed quality runs past 100 Mbit/s, more than the player's buffer can hold.
  // In slow motion a second of video lasts longer and holds more frames, so it is allowed more bits.
  const slow = Math.min(4, 1 / Math.min(1, plan.speed));
  const peak = Math.round(Math.max(8, (plan.width * plan.height * 30) / (1920 * 1080)) * slow);
  const cap = ["-maxrate", `${peak}M`, "-bufsize", `${peak * 2}M`];
  const quality: Record<VideoCodec, string[]> = {
    // A saved file is not waited for, so the card can take longer over it.
    h264_nvenc: ["-preset", save ? "p6" : "p4", "-rc", "vbr", "-cq", "21", "-b:v", "0", ...cap, "-bf", "0"],
    h264_qsv: ["-preset", "veryfast", "-global_quality", "22", "-bf", "0"],
    h264_amf: ["-quality", "speed", "-rc", "cqp", "-qp_i", "21", "-qp_p", "23", "-bf", "0"],
    libx264: ["-preset", "veryfast", "-crf", "20", ...cap, "-bf", "0"],
  };
  const output = save
    ? ["-movflags", "+faststart", ...(save.report ? ["-progress", "pipe:2", "-nostats"] : []), "-y", "-f", "mp4", save.to]
    : [
        "-movflags", "frag_keyframe+empty_moov+default_base_moof",
        // A player waits for a whole fragment, so a second of video each would hold up every start and seek.
        "-frag_duration", String(FRAGMENT_SECONDS * 1_000_000),
        "-flush_packets", "1",
        "-f", "mp4", "pipe:1",
      ];
  return [
    "-hide_banner", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "{size}", "-framerate", `${plan.output.num}/${plan.output.den}`, "-i", "pipe:0",
    ...(plan.hasAudio ? ["-ss", span.start.toFixed(6), "-i", file] : []),
    "-map", "0:v:0",
    ...(plan.hasAudio ? ["-map", "1:a:0", "-c:a", "aac", "-b:a", "160k", "-ac", "2"] : []),
    "-c:v", codec,
    ...quality[codec],
    "-pix_fmt", "yuv420p",
    "-profile:v", "high",
    "-g", String(Math.max(1, Math.round(fps))),
    "-colorspace", colour, "-color_primaries", colour, "-color_trc", colour,
    ...output,
  ];
}

const HELPERS: Record<Engine, string> = { svpflow: HELPER, lsfg: LSFG_HELPER, rife4: RIFE_HELPER };

/** The program that draws with these settings' engine. */
export const helperOf = (settings: Pick<InterpolationSettings, "engine">): string => HELPERS[settings.engine];

/** The folder with that program, or null when this PC can't run the engine. */
export function toolsDirFor(settings: Pick<InterpolationSettings, "engine" | "lsfgDll">): string | null {
  if (settings.engine === "svpflow") return smoothToolsDir();
  if (settings.engine === "rife4") return rifeToolsDir();
  return findLosslessDll(settings.lsfgDll) === null ? null : lsfgToolsDir();
}

/**
 * For LSFG, `settings.lsfgDll` is where the DLL was found, as `describeSmooth` leaves it. `live` says that somebody
 * watches while it is made, which RIFE keeps up with by looking for motion in a smaller picture.
 */
export function helperArgs(libs: string, plan: SmoothPlan, span: Span, settings: InterpolationSettings, live = false): string[] {
  const frames = [
    "--size", `${plan.width}x${plan.height}`,
    "--fps", `${plan.source.num}/${plan.source.den}`,
    "--frames", String(span.frames),
    "--first-input", String(span.firstInput),
    "--start-output", String(span.startOutput),
  ];
  if (settings.engine === "lsfg") {
    const quality = lsfgQuality(settings);
    return [
      "--dll", settings.lsfgDll,
      "--lsfg", settings.lsfgVersion,
      ...frames,
      "--out-fps", `${plan.output.num}/${plan.output.den}`,
      "--matrix", colourOf(plan),
      "--flow-scale", String(quality.flowScale),
      ...(quality.performance ? ["--performance"] : []),
    ];
  }
  if (settings.engine === "rife4") {
    return [
      ...frames,
      "--out-fps", `${plan.output.num}/${plan.output.den}`,
      "--matrix", colourOf(plan),
      "--cache", rifeCacheFile(),
      ...(settings.rifeDetail === null ? [] : ["--detail", String(settings.rifeDetail)]),
      ...(live ? ["--live", String(plan.speed)] : []),
    ];
  }
  // The plan's output rate is the screen's when the target follows it; other targets ignore it.
  const options = engineOptions(settings, plan.source.num / plan.source.den, plan.output.num / plan.output.den, plan.speed === 1 ? undefined : plan.output);
  return [
    "--libs", libs,
    ...frames,
    "--super", options.super,
    "--analyse", options.analyse,
    "--smooth", options.smooth,
    ...(options.halfSearch ? ["--half"] : []),
    ...(options.nvof ? ["--nvof"] : []),
  ];
}

type Helper = ChildProcessByStdio<null, Readable, Readable>;

const STREAMS_KEY = Symbol.for("gather.smooth.streams");

interface Streams {
  /** Running streams, oldest first. A viewer that moved on without closing must not keep the card busy. */
  stops: Set<() => void>;
  /** Told whenever the number of streams changes, so background work can stand aside. */
  listener: ((running: number) => void) | null;
}

function streamsState(): Streams {
  const holder = globalThis as unknown as Record<symbol, Streams | undefined>;
  return (holder[STREAMS_KEY] ??= { stops: new Set(), listener: null });
}

export function watchLiveStreams(listener: (running: number) => void): void {
  streamsState().listener = listener;
  listener(streamsState().stops.size);
}

export interface SmoothStream {
  body: Readable;
  stop: () => void;
  /** What the program and its two ffmpegs complained about, for the log. */
  errors: () => string;
  /** True when the whole rest of the video was made, false when the stream was stopped or failed. */
  done: Promise<boolean>;
}

export async function startStream(ffmpeg: string, libs: string, file: string, plan: SmoothPlan, span: Span, settings: InterpolationSettings, codec: VideoCodec): Promise<SmoothStream> {
  const state = streamsState();
  const streams = state.stops;
  for (const stop of [...streams].slice(0, Math.max(0, streams.size - MAX_STREAMS + 1))) stop();

  // The program runs both ffmpegs itself, so the raw frames never pass through this server.
  const args = [...helperArgs(libs, plan, span, settings, true), "--", ffmpeg, ...decodeArgs(file, plan, span), "--encode", ...encodeArgs(file, plan, span, codec)];
  const helper: Helper = spawn(join(libs, helperOf(settings)), args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  helper.stderr.setEncoding("utf8").on("data", (text: string) => {
    log = (log + text).slice(-4000);
  });
  helper.on("error", (error) => {
    log += error.message;
  });
  let stopped = false;
  const forget = () => {
    if (streams.delete(stop)) state.listener?.(streams.size);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    forget();
    if (helper.exitCode === null) killTree(helper);
    helper.stdout.destroy();
  };
  const done = new Promise<boolean>((resolve) => {
    helper.once("close", (code) => {
      forget();
      resolve(code === 0 && !stopped);
    });
    helper.once("error", () => resolve(false));
  });
  streams.add(stop);
  state.listener?.(streams.size);

  if (!(await started(helper)) || stopped) {
    stop();
    throw new Error(log.trim() || "Smooth motion didn't start.");
  }
  return { body: helper.stdout, stop, errors: () => log.trim(), done };
}

/** The first start builds its shaders, which takes seconds. Longer than this is a program that hangs. */
const START_TIMEOUT_MS = 60_000;

/** Whether the program got its engine and both ffmpegs going, which it says with the size of its frames. */
function started(helper: Helper): Promise<boolean> {
  return new Promise((answer) => {
    let text = "";
    const resolve = (going: boolean) => {
      clearTimeout(timer);
      answer(going);
    };
    const timer = setTimeout(() => resolve(false), START_TIMEOUT_MS);
    const read = (chunk: string) => {
      text += chunk;
      if (!/^size \d+ \d+/m.test(text)) return;
      helper.stderr.off("data", read);
      resolve(true);
    };
    helper.stderr.on("data", read);
    helper.once("close", () => resolve(false));
    helper.once("error", () => resolve(false));
  });
}

const PROBES_KEPT = 50;
const probes = new Map<string, VideoProbe>();

/** Looking a video over starts ffmpeg, and every start and seek of its stream asks again. */
async function probeOnce(ffmpeg: string, file: string): Promise<VideoProbe | null> {
  const { mtimeMs, size } = await stat(file);
  const key = `${file}|${mtimeMs}|${size}`;
  const known = probes.get(key);
  if (known) return known;
  const probe = await probeVideo(ffmpeg, file);
  if (probe) probes.set(key, probe);
  if (probes.size > PROBES_KEPT) probes.delete(probes.keys().next().value!);
  return probe;
}

/** Everything a stream needs that is slow to find out, or null with why not. */
export async function prepareSmooth(ffmpeg: string, file: string, settings: InterpolationSettings, screenFps?: number, speed = 1, maxFps?: number) {
  const probe = await probeOnce(ffmpeg, file);
  if (!probe) return null;
  const plan = planOf(probe, settings, screenFps, speed, maxFps);
  if (!plan) return null;
  const codec: VideoCodec = (await detectGpuEncoder(ffmpeg)) ?? "libx264";
  return { plan, codec };
}
