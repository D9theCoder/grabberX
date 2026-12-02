import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  clearOfflineFailure,
  hasOfflineFailure,
  loadOfflineFailures,
  OFFLINE_FAILURE_TTL_MS,
  OFFLINE_MAX_ATTEMPTS,
  offlineRetryAt,
  recordOfflineFailure,
  resetOfflineFailures,
} from "@/server/offline/failures";

let sandbox = "";
const TEN_MINUTES = 10 * 60 * 1000;

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-failures-"));
});

beforeEach(async () => {
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "home-"));
  resetOfflineFailures();
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

describe("offline failures", () => {
  it("does not give up on a file after one failure, but waits before trying again", async () => {
    const now = 1_000_000;
    await recordOfflineFailure("k", now);
    expect(hasOfflineFailure("k", now + 1)).toBe(false);
    expect(offlineRetryAt("k")).toBe(now + TEN_MINUTES);
  });

  it("waits longer after each failure and gives up after the limit", async () => {
    const now = 5_000_000;
    for (let attempt = 1; attempt < OFFLINE_MAX_ATTEMPTS; attempt++) {
      await recordOfflineFailure("k", now);
      expect(offlineRetryAt("k")).toBe(now + attempt * TEN_MINUTES);
      expect(hasOfflineFailure("k", now)).toBe(false);
    }
    await recordOfflineFailure("k", now);
    expect(hasOfflineFailure("k", now)).toBe(true);
    expect(offlineRetryAt("k")).toBe(0);
  });

  it("believes a settled failure for a week, then lets the file be tried again", async () => {
    const now = 9_000_000;
    for (let i = 0; i < OFFLINE_MAX_ATTEMPTS; i++) await recordOfflineFailure("k", now);
    expect(hasOfflineFailure("k", now + OFFLINE_FAILURE_TTL_MS - 1)).toBe(true);
    expect(hasOfflineFailure("k", now + OFFLINE_FAILURE_TTL_MS)).toBe(false);
  });

  it("gives up at once when the file itself is the cause, and still lets a week pass before believing it", async () => {
    const now = 3_000_000;
    await recordOfflineFailure("k", now, { settled: true });
    expect(hasOfflineFailure("k", now)).toBe(true);
    expect(offlineRetryAt("k")).toBe(0);
    expect(hasOfflineFailure("k", now + OFFLINE_FAILURE_TTL_MS)).toBe(false);
  });

  it("forgets a file once a copy is made", async () => {
    await recordOfflineFailure("k");
    await clearOfflineFailure("k");
    expect(offlineRetryAt("k")).toBe(0);
    expect(hasOfflineFailure("k")).toBe(false);
  });

  it("keeps failures across a restart", async () => {
    for (let i = 0; i < OFFLINE_MAX_ATTEMPTS; i++) await recordOfflineFailure("k");
    resetOfflineFailures();
    await loadOfflineFailures();
    expect(hasOfflineFailure("k")).toBe(true);
    expect(JSON.parse(await readFile(join(process.env.GATHER_HOME!, "offline-failed.json"), "utf8"))).toMatchObject({ version: 2 });
  });

  it("ignores a list written by the first version, whose timeouts were final answers", async () => {
    await writeFile(join(process.env.GATHER_HOME!, "offline-failed.json"), JSON.stringify({ version: 1, items: { old: { at: Date.now() } } }));
    await loadOfflineFailures();
    expect(hasOfflineFailure("old")).toBe(false);
  });

  it("treats a damaged file as empty", async () => {
    await writeFile(join(process.env.GATHER_HOME!, "offline-failed.json"), "{{");
    await loadOfflineFailures();
    expect(hasOfflineFailure("anything")).toBe(false);
  });
});
