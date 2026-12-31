// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { interpolationSettingsSchema, OPTION_FIELDS } from "@grabberx/shared/lib/interpolation";
import { decodeArgs, helperArgs, planOf, rateOf, smoothToolsDir, spanOf, startStream } from "@/server/smooth/stream";
import { ffmpeg, hasFfmpeg, inspect, makeClip, probeClip } from "@/test/video";

vi.mock("server-only", () => ({}));

const settings = (patch: object = {}) => interpolationSettingsSchema.parse(patch);
const probe = { containers: ["mp4"], durationSec: 10, videoCodec: "h264", pixFmt: "yuv420p", width: 721, height: 480, fps: 29.97, videoKbps: 1000, audio: null };

describe("smooth stream planning", () => {
  it.each([
    [29.97, 30000, 1001],
    [23.976, 24000, 1001],
    [30, 30, 1],
    [12.5, 12500, 1000],
  ])("keeps the rate of %d exact", (fps, num, den) => {
    expect(rateOf(fps)).toEqual({ num, den });
  });

  it("makes even sizes at the rate asked for or the screen's, and starts a seek a few source frames early", () => {
    expect(planOf(probe, settings())).toMatchObject({ width: 720, height: 480, output: { num: 60, den: 1 } });
    expect(planOf(probe, settings({ target: "x2" }))).toMatchObject({ output: { num: 60000, den: 1001 } });
    expect(planOf({ ...probe, fps: 60 }, settings())).toBeNull();
    expect(planOf({ ...probe, fps: null }, settings())).toBeNull();

    {
      const screen = settings({ target: "screen" });
      const plan = planOf(probe, screen, 165)!;
      expect(plan.output).toEqual({ num: 165, den: 1 });
      const args = helperArgs("libs", plan, spanOf(plan, 0), screen);
      expect(JSON.parse(args[args.indexOf("--smooth") + 1]!).rate).toEqual({ num: 165, den: 1, abs: true });
      expect(planOf({ ...probe, fps: 144 }, screen, 144)).toBeNull();
    }

    {
      const plan = planOf({ ...probe, fps: 30 }, settings())!;
      expect(spanOf(plan, 0)).toEqual({ start: 0, startOutput: 0, firstInput: 0, frames: 300 });
      expect(spanOf(plan, 5)).toEqual({ start: 5, startOutput: 300, firstInput: 147, frames: 300 });
      expect(spanOf(plan, 99).start).toBeLessThan(10);
    }
  });

  it("gives each program what it needs: motion source and search, or the DLL, rates and quality", () => {
    {
      const plan = planOf({ ...probe, fps: 30 }, settings())!;
      const span = spanOf(plan, 0);
      expect(helperArgs("libs", plan, span, settings({ preset: "fast" }))).toContain("--half");
      expect(helperArgs("libs", plan, span, settings({ motion: "nvof" }))).toContain("--nvof");
      expect(decodeArgs("a.mp4", plan, span)).not.toContain("-ss");
    }

    {
      const lsfg = settings({ engine: "lsfg", lsfgDll: "C:\\Lossless.dll", lsfgFlowScale: 0.5, lsfgPerformance: true });
      const plan = planOf({ ...probe, fps: 30 }, lsfg)!;
      const args = helperArgs("libs", plan, spanOf(plan, 0), lsfg);
      const after = (flag: string) => args[args.indexOf(flag) + 1];
      expect(after("--dll")).toBe("C:\\Lossless.dll");
      expect([after("--fps"), after("--out-fps"), after("--flow-scale"), after("--matrix")]).toEqual(["30/1", "60/1", "0.5", "smpte170m"]);
      expect(after("--lsfg")).toBe("3.1");
      expect(args).toContain("--performance");
      const four = helperArgs("libs", plan, spanOf(plan, 0), { ...lsfg, lsfgVersion: "4" });
      expect(four[four.indexOf("--lsfg") + 1]).toBe("4");
      expect(four).not.toContain("--performance");
      expect(args).not.toContain("--libs");
    }

    {
      const rife = settings({ engine: "rife4", rifeDetail: 540 });
      const plan = { ...planOf({ ...probe, fps: 30 }, rife)!, speed: 0.5 };
      const args = helperArgs("libs", plan, spanOf(plan, 0), rife, true);
      const after = (flag: string) => args[args.indexOf(flag) + 1];
      expect([after("--fps"), after("--out-fps"), after("--detail"), after("--live"), after("--matrix")]).toEqual(["30/1", "60/1", "540", "0.5", "smpte170m"]);
      // Nobody waits for a file, so it is made at the full detail.
      const saved = helperArgs("libs", plan, spanOf(plan, 0), settings({ engine: "rife4" }));
      expect(saved).not.toContain("--live");
      expect(saved).not.toContain("--detail");
    }
  });
});

// Needs `node scripts/svpflow/build.mjs` and a fetched ffmpeg; skipped where either is missing, as in CI.
const libs = smoothToolsDir();

describe.skipIf(libs === null || !hasFfmpeg())("open-svpflow on this PC", () => {
  let dir = "";
  let file = "";

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "smooth-"));
    file = join(dir, "in.mp4");
    makeClip(file, { sound: true });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function smooth(patch: object, from = 0, source = file) {
    const chosen = settings(patch);
    const plan = planOf(probeClip(source), chosen)!;
    const stream = await startStream(ffmpeg, libs!, source, plan, spanOf(plan, from), chosen, "libx264");
    return { ...(await inspect(stream.body)), errors: stream.errors() };
  }

  it("starts part way in, and scales a video down to the size limit on the way", async () => {
    {
      const large = join(dir, "large.mp4");
      makeClip(large, { seconds: 1, size: "2560x1440" });
      const result = await smooth({}, 0, large);
      expect(result.report, result.errors).toContain("1920x1080");
    }

    {
      const result = await smooth({}, 1);
      expect(result.frames, result.errors).toBeGreaterThanOrEqual(58);
      expect(result.frames).toBeLessThanOrEqual(61);
    }
  }, 30_000);

  it.each([1, 2, 11, 13, 21, 22, 23])("renders method %i at twice the frames", async (algo) => {
    const result = await smooth({ values: { "smooth.algo": algo } });
    expect(result.frames, result.errors).toBeGreaterThanOrEqual(118);
  }, 30_000);

  // Every option at every choice, or both ends of its range. Slow, so only on request: SMOOTH_FULL=1.
  const cases = OPTION_FIELDS.flatMap((field) => {
    const range = () => [field.min!, field.max!];
    const values = field.kind === "toggle" ? [true, false] : (field.choices?.map((choice) => choice.value) ?? range());
    return values.map((value) => [field.id, value] as const);
  });
  it.skipIf(!process.env.SMOOTH_FULL).each(cases)("takes %s = %s", async (id, value) => {
    const result = await smooth({ motion: id.startsWith("smooth.nvof.") ? "nvof" : "search", values: { [id]: value } });
    expect(result.frames, result.errors).toBeGreaterThanOrEqual(100);
  }, 30_000);
});
