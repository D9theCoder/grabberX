import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import type { LibraryEntry, RunEvent, Settings } from "@grabberx/shared/lib/spec";
import { checkSteps } from "@grabberx/shared/lib/command";
import { NEW_FILES_CAP } from "@/lib/update-check";
import type { ProcessResult, StartProcessOptions } from "@/server/runner";
import { UpdateChecker } from "@/server/update-check";
import { checkStore, dropCheckResult } from "@/server/update-check-store";
import { makeSandbox, put, settingsOf } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

let box: Sandbox;
let settings: Settings;

const saved: RunEvent = { t: "file", kind: "saved", path: "a.jpg" };
const skipped: RunEvent = { t: "file", kind: "skipped", path: "b.jpg" };
const error = (line: string): RunEvent => ({ t: "log", level: "error", line });

function checker(
  folders: string[],
  script: (options: StartProcessOptions) => { events?: RunEvent[]; exitCode?: number } = () => ({}),
  active: string[] = [],
) {
  const calls: StartProcessOptions[] = [];
  const instance = new UpdateChecker({
    startProcess: (options) => {
      calls.push(options);
      const { events = [], exitCode = 0 } = script(options);
      const done = new Promise<ProcessResult>((resolve) => {
        setImmediate(() => {
          for (const event of events) options.onEvent(event);
          resolve({ exitCode });
        });
      });
      return { pid: 1, done, stop: async () => {} };
    },
    listAccounts: async () => folders.map((folder) => ({ folder, layout: "byType" }) as LibraryEntry),
    listRuns: async () => [],
    getSettings: async () => settings,
    isActive: (folder) => active.includes(folder),
    pauseAccount: async (folder) => {
      settings = { ...settings, pausedAccounts: [...settings.pausedAccounts, folder] };
    },
  });
  return { instance, calls };
}

async function resultsAfter(instance: UpdateChecker) {
  instance.start();
  await instance.idle();
  const state = instance.snapshot();
  if (state.status !== "done") throw new Error("the check did not finish");
  return state.results;
}

const realArchive = () => join(box.media, "acct", "archive.sqlite3");

beforeEach(async () => {
  box = await makeSandbox();
  settings = settingsOf({ mediaRoot: box.media, galleryDlPath: "gallery-dl", cookies: { browser: "none" } });
  await put(box.media, "acct/archive.sqlite3", "the real archive");
  checkStore.state = { status: "idle" };
});

afterEach(() => box.remove());

describe("checkSteps", () => {
  it("never points --no-download at the account's own archive", () => {
    const spec = { ...createDefaultSpec(settings), account: "acct" };
    const steps = checkSteps(spec, settings, "C:/scratch/archive.sqlite3");
    expect(steps.map((step) => step.label)).toEqual(["images", "videos"]);
    for (const { argv, workers } of steps) {
      expect(workers).toBeUndefined();
      expect(argv).toContain("--no-download");
      expect(argv[argv.indexOf("--download-archive") + 1]).toBe("C:/scratch/archive.sqlite3");
      expect(argv.filter((token) => token.includes("acct/archive.sqlite3"))).toEqual([]);
    }
  });
});

describe("UpdateChecker", () => {
  it("hands gallery-dl a copy of the archive and leaves the real one alone", async () => {
    const copies: string[] = [];
    const { instance, calls } = checker(["acct"], (options) => {
      copies.push(options.argv[options.argv.indexOf("--download-archive") + 1]!);
      return {};
    });
    await resultsAfter(instance);
    expect(calls.length).toBeGreaterThan(0);
    for (const copy of copies) expect(copy.startsWith(box.media)).toBe(false);
    expect(await readFile(realArchive(), "utf8")).toBe("the real archive");
  });

  it("calls an account stale only for files it does not have", async () => {
    await mkdir(join(box.media, "old"));
    const { instance } = checker(["acct", "old"], (options) => ({
      events: options.argv.at(-1)?.includes("acct") ? [saved, skipped] : [skipped],
    }));
    expect(await resultsAfter(instance)).toEqual([
      { folder: "acct", state: "stale", newFiles: 2, more: false },
      { folder: "old", state: "current" },
    ]);
  });

  it("stops counting at the cap", async () => {
    const { instance, calls } = checker(["acct"], () => ({ events: Array.from({ length: NEW_FILES_CAP + 5 }, () => saved) }));
    expect(await resultsAfter(instance)).toEqual([{ folder: "acct", state: "stale", newFiles: NEW_FILES_CAP, more: true }]);
    expect(calls).toHaveLength(1);
  });

  it("does not call a failed check up to date", async () => {
    const events = [error("[twitter][error] AuthRequired: authentication required")];
    const { instance } = checker(["acct"], () => ({ events, exitCode: 16 }));
    const reason = "The site asked you to sign in again.";
    expect(await resultsAfter(instance)).toEqual([{ folder: "acct", state: "unknown", reason }]);
  });

  it("stops asking a site that is limiting requests", async () => {
    await mkdir(join(box.media, "other"));
    const { instance, calls } = checker(["acct", "other"], () => ({
      events: [{ t: "wait", reason: "rateLimit", seconds: 60, attempt: 0, of: 0 }],
    }));
    expect((await resultsAfter(instance)).map((result) => result.state)).toEqual(["unknown", "unknown"]);
    expect(calls).toHaveLength(1);
  });

  it("leaves a downloading account alone", async () => {
    const { instance, calls } = checker(["acct"], undefined, ["acct"]);
    await resultsAfter(instance);
    expect(calls).toHaveLength(0);
  });

  it("forgets a result once the account is queued for download", async () => {
    const { instance } = checker(["acct"], () => ({ events: [saved] }));
    await resultsAfter(instance);
    dropCheckResult("acct");
    const state = instance.snapshot();
    expect(state.status === "done" && state.results).toEqual([]);
  });

  it("pauses an account that is gone, and leaves it out of the next check", async () => {
    const events = [error("[twitter][error] NotFoundError: Requested user could not be found")];
    const { instance, calls } = checker(["acct"], () => ({ events, exitCode: 4 }));
    const reason = "The account is gone or was taken down. Its updates are now paused.";
    expect(await resultsAfter(instance)).toEqual([{ folder: "acct", state: "unknown", reason }]);
    expect(settings.pausedAccounts).toEqual(["acct"]);
    const asked = calls.length;
    expect(await resultsAfter(instance)).toEqual([]);
    expect(calls).toHaveLength(asked);
  });
});
