import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobSpec, Run } from "@/lib/spec";
import { DEFAULT_ADVANCED } from "@/lib/spec";
import { runAgain, startRun } from "@/app/actions";
import { saveRun, saveSettings } from "@/server/store";

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn<(spec: JobSpec) => Promise<Run>>(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/scheduler", () => ({ refreshScheduler: vi.fn() }));
vi.mock("@/server/run-queue", () => ({
  runQueue: { enqueue: mocks.enqueue, findActive: vi.fn(), queuePosition: () => 0 },
}));

let sandbox = "";
let media = "";

beforeEach(async () => {
  if (sandbox === "") sandbox = await mkdtemp(join(tmpdir(), "gather-actions-"));
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "home-"));
  media = await mkdtemp(join(sandbox, "media-"));
  await saveSettings({ mediaRoot: media });
  mocks.enqueue.mockReset();
  mocks.enqueue.mockImplementation(async (spec) => record("2026-11-12T09-00-00_queued", spec));
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

function spec(overrides: Partial<JobSpec> = {}): JobSpec {
  return {
    site: "bluesky",
    account: "name.bsky.social",
    media: "all",
    layout: { kind: "byType" },
    simulate: false,
    advanced: { ...DEFAULT_ADVANCED, parallel: 4 },
    ...overrides,
  };
}

function record(id: string, runSpec: JobSpec): Run {
  return { id, spec: runSpec, steps: [], status: "done", stepIndex: 0, counts: { saved: 0, skipped: 0, failed: 0 } };
}

const queued = () => mocks.enqueue.mock.calls[0]![0];

describe("startRun", () => {
  it("ignores the client's layout and keeps parallel downloads where the resolved one allows them", async () => {
    const result = await startRun(spec({ layout: { kind: "byMonth" } }));

    expect(result.ok).toBe(true);
    expect(queued().layout).toEqual({ kind: "byType" });
    expect(queued().advanced.parallel).toBe(4);
  });

  it("drops parallel downloads the resolved layout blocks", async () => {
    await mkdir(join(media, "name.bsky.social", "2025-03"), { recursive: true });
    await writeFile(join(media, "name.bsky.social", "2025-03", "1_1.jpg"), "x");

    await startRun(spec());

    expect(queued().layout).toEqual({ kind: "byMonth" });
    expect(queued().advanced.parallel).toBeUndefined();
  });
});

describe("runAgain", () => {
  it("repeats the recorded layout even when a newer run used another", async () => {
    const layout = { kind: "custom" as const, template: ["{date:%Y}"] };
    const older = "2026-11-10T09-00-00_name.bsky.social";
    await saveRun(record(older, spec({ layout })));
    await saveRun(record("2026-11-11T09-00-00_name.bsky.social", spec({ layout: { kind: "flat" } })));

    const result = await runAgain(older);

    expect(result.ok).toBe(true);
    expect(queued().layout).toEqual(layout);
  });
});
