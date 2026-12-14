import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { devRoot } from "@/server/dev-root";
import { parseVideoProbe } from "@/server/offline/ffmpeg";

const bundled = join(devRoot(), "build", "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
/** The app's own order from source: the fetched ffmpeg, else the one on PATH. */
export const ffmpeg = existsSync(bundled) ? bundled : "ffmpeg";
export const hasFfmpeg = () => spawnSync(ffmpeg, ["-version"]).status === 0;

/** Writes a test pattern of `seconds` at 30 frames a second, with a tone when `sound` is set. */
export function makeClip(path: string, { seconds = 2, size = "640x360", sound = false } = {}): void {
  const picture = ["-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30`];
  const audio = sound ? ["-f", "lavfi", "-i", "sine"] : [];
  const codec = ["-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", ...(sound ? ["-c:a", "aac"] : [])];
  spawnSync(ffmpeg, ["-loglevel", "error", ...picture, ...audio, "-t", String(seconds), ...codec, path]);
}

export const probeClip = (path: string) => parseVideoProbe(spawnSync(ffmpeg, ["-hide_banner", "-i", path], { encoding: "utf8" }).stderr)!;

/** Reads a whole stream and lets ffmpeg describe it and count its frames. */
export async function inspect(body: AsyncIterable<unknown>): Promise<{ frames: number; report: string }> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(chunk as Buffer);
  const args = ["-hide_banner", "-i", "pipe:0", "-map", "0:v:0", "-f", "null", "-"];
  const report = spawnSync(ffmpeg, args, { input: Buffer.concat(chunks), encoding: "utf8" }).stderr;
  return { frames: Number([...report.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0), report };
}
