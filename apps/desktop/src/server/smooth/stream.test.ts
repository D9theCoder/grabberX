// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { interpolationSettingsSchema, OPTION_FIELDS } from "@grabberx/shared/lib/interpolation";
import { devRoot } from "@/server/dev-root";
import { decodeArgs, helperArgs, planOf, rateOf, smoothToolsDir, spanOf, startStream } from "@/server/smooth/stream";
import { parseVideoProbe } from "@/server/offline/ffmpeg";

vi.mock("server-only", () => ({}));

const settings = (patch: object = {}) => interpolationSettingsSchema.parse(patch);
const probe = { containers: ["mp4"], durationSec: 10, videoCodec: "h264", pixFmt: "yuv420p", width: 721, height: 480, fps: 29.97, videoKbps: 1000, audio: null };

describe("smooth stream planning", () => {
  it("keeps NTSC rates exact", () => {
    expect(rateOf(29.97)).toEqual({ num: 30000, den: 1001 });
    expect(rateOf(23.976)).toEqual({ num: 24000, den: 1001 });
    expect(rateOf(30)).toEqual({ num: 30, den: 1 });
    expect(rateOf(12.5)).toEqual({ num: 12500, den: 1000 });
  });

  it("makes even sizes and doubles the rate on request", () => {
    expect(planOf(probe, settings())).toMatchObject({ width: 720, height: 480, output: { num: 60, den: 1 } });
    expect(planOf(probe, settings({ target: "x2" }))).toMatchObject({ output: { num: 60000, den: 1001 } });
    expect(planOf({ ...probe, fps: 60 }, settings())).toBeNull();
    expect(planOf({ ...probe, fps: null }, settings())).toBeNull();
  });

  it("makes the screen's rate, and hands it to the program", () => {
    const plan = planOf(probe, settings({ target: "screen" }), 165)!;
    expect(plan.output).toEqual({ num: 165, den: 1 });
    const args = helperArgs("libs", plan, spanOf(plan, 0), settings({ target: "screen" }));
    expect(JSON.parse(args[args.indexOf("--smooth") + 1]!).rate).toEqual({ num: 165, den: 1, abs: true });
    expect(planOf({ ...probe, fps: 144 }, settings({ target: "screen" }), 144)).toBeNull();
  });

  it("starts a seek a few source frames early and names the output frame", () => {
    const plan = planOf({ ...probe, fps: 30 }, settings())!;
    expect(spanOf(plan, 0)).toEqual({ start: 0, startOutput: 0, firstInput: 0, frames: 300 });
    expect(spanOf(plan, 5)).toEqual({ start: 5, startOutput: 300, firstInput: 147, frames: 300 });
    expect(spanOf(plan, 99).start).toBeLessThan(10);
  });

  it("passes the motion source and half search to the program", () => {
    const plan = planOf({ ...probe, fps: 30 }, settings())!;
    const span = spanOf(plan, 0);
    expect(helperArgs("libs", plan, span, settings({ preset: "fast" }))).toContain("--half");
    expect(helperArgs("libs", plan, span, settings({ motion: "nvof" }))).toContain("--nvof");
    expect(decodeArgs("a.mp4", plan, span)).not.toContain("-ss");
  });

  it("gives LSFG's program the DLL, the rates and the quality", () => {
    const lsfg = settings({ engine: "lsfg", lsfgDll: "C:\\Lossless.dll", lsfgFlowScale: 0.5, lsfgPerformance: true });
    const plan = planOf({ ...probe, fps: 30 }, lsfg)!;
    const args = helperArgs("libs", plan, spanOf(plan, 0), lsfg);
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after("--dll")).toBe("C:\\Lossless.dll");
    expect([after("--fps"), after("--out-fps"), after("--flow-scale"), after("--matrix")]).toEqual(["30/1", "60/1", "0.5", "smpte170m"]);
    expect(args).toContain("--performance");
    expect(args).not.toContain("--libs");
  });
});

// Needs `node scripts/svpflow/build.mjs` and a fetched ffmpeg; skipped where either is missing, as in CI.
const ffmpeg = join(devRoot(), "build", "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
const libs = smoothToolsDir();
const ready = libs !== null && spawnSync(ffmpeg, ["-version"]).status === 0;

describe.skipIf(!ready)("open-svpflow on this PC", () => {
  let dir = "";
  let file = "";

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "smooth-"));
    file = join(dir, "in.mp4");
    spawnSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-f", "lavfi", "-i", "sine", "-t", "2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", file]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function smooth(patch: object, from = 0): Promise<{ frames: number; errors: string }> {
    const info = parseVideoProbe(spawnSync(ffmpeg, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr)!;
    const chosen = settings(patch);
    const plan = planOf(info, chosen)!;
    const stream = await startStream(ffmpeg, libs!, file, plan, spanOf(plan, from), chosen, "libx264");
    const chunks: Buffer[] = [];
    for await (const chunk of stream.body) chunks.push(chunk as Buffer);
    const counted = spawnSync(ffmpeg, ["-hide_banner", "-i", "pipe:0", "-map", "0:v:0", "-f", "null", "-"], { input: Buffer.concat(chunks), encoding: "utf8" });
    const frames = Number([...counted.stderr.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
    return { frames, errors: stream.errors() };
  }

  it("scales a video down to the size limit on the way", async () => {
    const large = join(dir, "large.mp4");
    spawnSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=2560x1440:rate=30", "-t", "1", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", large]);
    const info = parseVideoProbe(spawnSync(ffmpeg, ["-hide_banner", "-i", large], { encoding: "utf8" }).stderr)!;
    const chosen = settings({});
    const plan = planOf(info, chosen)!;
    const stream = await startStream(ffmpeg, libs!, large, plan, spanOf(plan, 0), chosen, "libx264");
    const chunks: Buffer[] = [];
    for await (const chunk of stream.body) chunks.push(chunk as Buffer);
    const out = spawnSync(ffmpeg, ["-hide_banner", "-i", "pipe:0"], { input: Buffer.concat(chunks), encoding: "utf8" }).stderr;
    expect(out, stream.errors()).toContain("1920x1080");
  }, 30_000);

  it.each([1, 2, 11, 13, 21, 22, 23])("renders method %i at twice the frames", async (algo) => {
    const result = await smooth({ values: { "smooth.algo": algo } });
    expect(result.frames, result.errors).toBeGreaterThanOrEqual(118);
  }, 30_000);

  it("starts part way in", async () => {
    const result = await smooth({}, 1);
    expect(result.frames, result.errors).toBeGreaterThanOrEqual(58);
    expect(result.frames).toBeLessThanOrEqual(61);
  }, 30_000);

  // Every option at every choice, or both ends of its range. Slow, so only on request: SMOOTH_FULL=1.
  const cases = OPTION_FIELDS.flatMap((field) => {
    const values = field.kind === "toggle" ? [true, false] : field.kind === "choice" ? field.choices!.map((choice) => choice.value) : [field.min!, field.max!];
    return values.map((value) => [field.id, value] as const);
  });
  it.skipIf(!process.env.SMOOTH_FULL).each(cases)("takes %s = %s", async (id, value) => {
    const result = await smooth({ motion: id.startsWith("smooth.nvof.") ? "nvof" : "search", values: { [id]: value } });
    expect(result.frames, result.errors).toBeGreaterThanOrEqual(100);
  }, 30_000);
});
