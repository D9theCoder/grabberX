import "server-only";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { devRoot } from "@/server/dev-root";
import { envFfmpeg, isPackaged } from "@/server/env";
import { savePoster } from "@/server/thumbs";

/**
 * The installer ships ffmpeg and the shell passes it as `GATHER_FFMPEG`; the packaged app uses only that, so it
 * never runs an arbitrary PATH binary. From source the order is `GATHER_FFMPEG`, the copy `npm run fetch:ffmpeg`
 * puts in `build/ffmpeg`, then PATH. Without any, the first desktop tile still captures a poster in the browser
 * and offline video copies are unavailable. The phone never uploads a poster.
 */

const DETECT_TIMEOUT_MS = 5_000;
const CAPTURE_TIMEOUT_MS = 20_000;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const MAX_LOG_BYTES = 64 * 1024;
const DURATION = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/;

let detected: Promise<string | null> | null = null;

function fetchedFfmpeg(): string | undefined {
  const path = join(/*turbopackIgnore: true*/ devRoot(), "build", "ffmpeg", "ffmpeg.exe");
  return existsSync(/*turbopackIgnore: true*/ path) ? path : undefined;
}

/** Windows' Chocolatey shim spawns the real ffmpeg, so killing only the shim can leave the decoder running. */
function killTree(child: ChildProcess): void {
  if (process.platform !== "win32" || child.pid === undefined) {
    child.kill();
    return;
  }
  const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
    shell: false,
    windowsHide: true,
    stdio: "ignore",
  });
  killer.on("error", () => child.kill());
}

export function findFfmpeg(): Promise<string | null> {
  if (detected !== null) return detected;
  const override = envFfmpeg();
  if (override === undefined && isPackaged()) {
    detected = Promise.resolve(null);
    return detected;
  }
  const binary = override ?? fetchedFfmpeg() ?? "ffmpeg";
  // A full path that exists is trusted without running it: the first launch of a 100 MB exe stalls the whole
  // server for over a second while Windows scans it. Only a PATH lookup has to be tried.
  if (isAbsolute(binary)) {
    detected = access(/*turbopackIgnore: true*/ binary).then(
      () => binary,
      () => null,
    );
    return detected;
  }
  detected = new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ChildProcess;
    try {
      child = spawn(/*turbopackIgnore: true*/ binary, ["-version"], { shell: false, windowsHide: true, stdio: "ignore" });
    } catch {
      finish(null);
      return;
    }
    timer = setTimeout(() => {
      killTree(child);
      finish(null);
    }, DETECT_TIMEOUT_MS);
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code === 0 ? binary : null));
  });
  return detected;
}

/** One frame at most 480 px on its longer side, as PNG, so `savePoster` can validate and re-encode it. */
export function posterArgs(fullPath: string, seekSeconds = "0.1"): string[] {
  return [
    "-hide_banner",
    "-loglevel",
    "info",
    "-nostats",
    "-nostdin",
    "-ss",
    seekSeconds,
    "-threads",
    "1",
    "-i",
    fullPath,
    "-frames:v",
    "1",
    "-an",
    "-vf",
    "scale=w='min(480,iw)':h='min(480,ih)':force_original_aspect_ratio=decrease",
    "-pix_fmt",
    "rgb24",
    "-f",
    "image2pipe",
    "-vcodec",
    "png",
    "pipe:1",
  ];
}

/** Reads the input's length from ffmpeg's `Duration: HH:MM:SS.ss` log line. */
export function durationFromLog(text: string): number | null {
  const match = DURATION.exec(text);
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export interface VideoPoster {
  bytes: number;
  seconds: number | null;
}

/** Captures one frame, stores the 480 px poster, and reports the length when ffmpeg logged it. */
export async function captureVideoPoster(
  binary: string,
  fullPath: string,
  file: { size: number; mtimeMs: number },
): Promise<VideoPoster | null> {
  // Very short clips (< 0.1 s, e.g. 1-frame MP4 loops) seek past EOF at -ss 0.1; fall back to frame 0.
  const first = await readFrame(binary, fullPath, "0.1");
  const frame = first.frame ?? (first.spawnFailed ? null : (await readFrame(binary, fullPath, "0")).frame);
  if (frame === null) return null;
  const stored = await savePoster(fullPath, file, frame.png, "idle");
  return stored === null ? null : { bytes: stored, seconds: frame.seconds };
}

interface ReadFrameResult {
  frame: { png: Buffer; seconds: number | null } | null;
  spawnFailed?: boolean;
}

function readFrame(binary: string, fullPath: string, seekSeconds = "0.1"): Promise<ReadFrameResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: ReadFrameResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ChildProcess;
    try {
      child = spawn(/*turbopackIgnore: true*/ binary, posterArgs(fullPath, seekSeconds), {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      finish({ frame: null, spawnFailed: true });
      return;
    }
    const chunks: Buffer[] = [];
    const log: Buffer[] = [];
    let size = 0;
    let logSize = 0;
    timer = setTimeout(() => {
      killTree(child);
      finish({ frame: null });
    }, CAPTURE_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_FRAME_BYTES) {
        killTree(child);
        finish({ frame: null });
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (logSize >= MAX_LOG_BYTES) return;
      logSize += chunk.length;
      log.push(chunk);
    });
    child.on("error", () => finish({ frame: null, spawnFailed: true }));
    child.on("close", (code) => {
      if (code !== 0 || chunks.length === 0) {
        finish({ frame: null });
        return;
      }
      finish({ frame: { png: Buffer.concat(chunks), seconds: durationFromLog(Buffer.concat(log).toString("utf8")) } });
    });
  });
}
