import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import type { Run, LibraryEntry, RunEvent, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { checkSteps } from "@grabberx/shared/lib/command";
import type { ProcessResult, StartProcessOptions } from "@/server/runner";
import { changeCheckHistory, readCheckHistory } from "@/server/check-history";
import { rememberSources } from "@/server/gallery-state";
import { RequestBudget } from "@/server/request-budget";
import { UpdateChecker } from "@/server/update-check";
import { checkStore, dropCheckResult, waitingOf } from "@/server/update-check-store";
import { jobSpec, makeSandbox, put, putArchive, runOf, settingsOf } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

let box: Sandbox;
let settings: Settings;
/** They save a second later, which by then would be into the next test's folder. */
let budgets: RequestBudget[] = [];
/** Stopped in `afterEach`, so a timed-out test never leaks checks into the next one. */
let instances: UpdateChecker[] = [];

const NOW = Date.parse("2026-12-16T12:00:00Z");
const limit: RunEvent = { t: "wait", reason: "rateLimit", seconds: 600, attempt: 0, of: 0 };
/** With a post in its archive an account's check is one pass; without one it is two. */
const withPosts = (...folders: string[]) => Promise.all(folders.map((folder) => putArchive(box.media, folder, ["twitter2120165612320411776_0_1"])));
/** The account a call asks about, from its address. */
const askedOf = (calls: StartProcessOptions[]) => calls.map(({ argv }) => /x\.com\/(.+)$/.exec(argv.at(-1)!)![1]!.replace("/media", ""));

const saved: RunEvent = { t: "file", kind: "saved", path: "a.jpg" };

function checker(
  folders: string[],
  script: (options: StartProcessOptions) => { events?: RunEvent[]; exitCode?: number } = () => ({}),
  active: string[] = [],
  site: SiteId = "x",
  runs: Run[] = [],
) {
  const calls: StartProcessOptions[] = [];
  const time = { now: NOW, slept: [] as number[] };
  const now = () => time.now;
  const budget = new RequestBudget(now, () => 0);
  budgets.push(budget);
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
    listAccounts: async () => {
      await rememberSources(folders.map((folder) => ({ folder, source: { site, account: folder } })));
      return folders.map((folder) => ({ folder, layout: "byType" }) as LibraryEntry);
    },
    listRuns: async () => runs,
    getSettings: async () => settings,
    isActive: (folder) => active.includes(folder),
    pauseAccount: async (folder) => {
      settings = { ...settings, pausedAccounts: [...settings.pausedAccounts, folder] };
    },
    now,
    budget,
    sleep: async (ms) => {
      time.slept.push(ms);
      time.now += ms;
    },
  });
  instances.push(instance);
  return { instance, calls, time };
}

async function resultsAfter(instance: UpdateChecker) {
  instance.start();
  await instance.idle();
  const state = instance.snapshot();
  if (state.status !== "done") throw new Error("the check did not finish");
  return state.results;
}

beforeEach(async () => {
  box = await makeSandbox();
  settings = settingsOf({ mediaRoot: box.media, galleryDlPath: "gallery-dl", cookies: { browser: "none" } });
  await put(box.media, "acct/archive.sqlite3", "the real archive");
  checkStore.state = { status: "idle" };
  checkStore.waiting.clear();
});

afterEach(async () => {
  await Promise.all(instances.map(async (instance) => {
    await instance.cancel();
    await instance.idle();
  }));
  instances = [];
  await Promise.all(budgets.map((budget) => budget.flush()));
  budgets = [];
  await box.remove();
});

describe("checkSteps", () => {
  it("never points --no-download at the account's own archive", () => {
    const spec = { ...createDefaultSpec(settings), account: "acct" };
    const steps = checkSteps(spec, settings, "C:/scratch/archive.sqlite3");
    expect(steps.map((step) => step.label)).toEqual(["all"]);
    for (const { argv, workers } of steps) {
      expect(workers).toBeUndefined();
      expect(argv).toContain("--no-download");
      expect(argv[argv.indexOf("--download-archive") + 1]).toBe("C:/scratch/archive.sqlite3");
      expect(argv.filter((token) => token.includes("acct/archive.sqlite3"))).toEqual([]);
    }
  });
});

describe("UpdateChecker", () => {
  it("still says what new posts there are when the stories can't be read", async () => {
    settings = { ...settings, storyUpdates: "always" };
    await putArchive(box.media, "acct", ["instagram100"]);
    const { instance, calls } = checker(
      ["acct"],
      ({ argv }) => (argv.at(-1)!.includes("/stories/") ? { exitCode: 4, events: [{ t: "log", level: "error", line: "[instagram][error] HTTP redirect to login page" }] } : { events: [saved] }),
      [],
      "instagram",
    );
    expect(await resultsAfter(instance)).toMatchObject([{ folder: "acct", state: "stale", newFiles: 1 }]);
    expect(calls.length).toBeGreaterThan(1);
  });

  it("knows when the stories were read, and that a story TikTok kept back wasn't", async () => {
    settings = { ...settings, storyUpdates: "always" };
    await putArchive(box.media, "acct", ["tiktok7300000000000000001_1_v1"]);
    const line = "[tiktok][error] https://www.tiktok.com/@acct: failed to retrieve story/item_list page 1";
    let fails = true;
    const { instance } = checker(["acct"], ({ argv }) => ({ events: fails && argv.some((arg) => arg.includes("story_")) ? [{ t: "log", level: "error", line }] : [] }), [], "tiktok");
    expect(await resultsAfter(instance)).toMatchObject([{ folder: "acct", state: "current" }]);
    const failed = (await readCheckHistory()).accounts.acct;
    expect(failed).toMatchObject({ checkedAt: expect.any(Number), storiesTriedAt: expect.any(Number) });
    expect(failed).not.toHaveProperty("storiesAt");
    fails = false;
    await resultsAfter(instance);
    expect((await readCheckHistory()).accounts.acct).toHaveProperty("storiesAt");
  });

  it("asks about an opened account by itself when its check is old, and keeps what it found for the page", async () => {
    await withPosts("acct");
    const { instance, calls, time } = checker(["acct"], () => ({ events: [saved, saved] }));
    await changeCheckHistory((history) => {
      history.accounts = { acct: { checkedAt: NOW - 3600_000 } };
    });
    await instance.checkOpened("acct");
    expect(calls).toHaveLength(0);

    time.now += 20 * 24 * 3600_000;
    await instance.checkOpened("acct");
    expect(calls).toHaveLength(1);
    expect(waitingOf("acct")).toEqual({ newFiles: 2, more: false });
    // The Library's own check has nothing to report.
    expect(instance.snapshot()).toEqual({ status: "idle" });
    time.now += 24 * 3600_000;
    await instance.checkOpened("acct");
    expect(calls).toHaveLength(1);
    dropCheckResult("acct");
    expect(waitingOf("acct")).toBeUndefined();
  });

  it("asks about an opened account that has only highlights once, and then waits as for any other", async () => {
    settings = { ...settings, storyUpdates: "account" };
    await putArchive(box.media, "acct", ["instagramstory_1"]);
    const runs = [runOf("2026-01-01T09-00-00_acct", jobSpec({ site: "instagram", account: "acct", content: ["highlights"] }), { startedAt: "2026-01-01T09:00:00.000Z" })];
    const { instance, calls, time } = checker(["acct"], () => ({ events: [] }), [], "instagram", runs);
    await instance.checkOpened("acct");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.argv.at(-1)).toContain("/highlights/");
    time.now += 6 * 3600_000;
    await instance.checkOpened("acct");
    expect(calls).toHaveLength(1);
  });

  it("leaves an opened account alone when it is paused or the site needs a rest", async () => {
    await withPosts("acct");
    settings = { ...settings, pausedAccounts: ["acct"] };
    const paused = checker(["acct"]);
    await paused.instance.checkOpened("acct");
    expect(paused.calls).toHaveLength(0);
    settings = { ...settings, pausedAccounts: [] };
    const limited = checker(["acct"], () => ({ events: [limit] }));
    await limited.instance.checkOpened("acct");
    limited.time.now += 5 * 60_000;
    await limited.instance.checkOpened("acct");
    expect(limited.calls).toHaveLength(1);
    expect(waitingOf("acct")).toBeUndefined();
  });

  it("spreads a long check over the site's windows", async () => {
    const folders = Array.from({ length: 60 }, (_, i) => `acct${i + 10}`);
    await withPosts(...folders);
    const { instance, calls, time } = checker(folders);
    expect(await resultsAfter(instance)).toHaveLength(60);
    expect(calls).toHaveLength(60);
    // 100 requests a window and 2 a check: 50 accounts, then the next window.
    expect(time.slept).toEqual([15 * 60_000]);
  }, 20_000);

  it("goes on after a restart with the accounts that were left, but not once it was stopped", async () => {
    {
      await withPosts("other");
      await changeCheckHistory((history) => {
        const results = [{ folder: "acct", state: "stale" as const, newFiles: 3, more: false }];
        history.pending = { startedAt: NOW - 60_000, total: 2, folders: ["other"], results };
      });
      const { instance, calls } = checker(["acct", "other"]);
      await instance.resume();
      await instance.idle();
      expect(askedOf(calls)).toEqual(["other"]);
      const state = instance.snapshot();
      expect(state).toMatchObject({ status: "done", total: 2, checked: 2 });
      expect(state.status === "done" && state.results.map((result) => [result.folder, result.state])).toEqual([["acct", "stale"], ["other", "current"]]);
    }

    {
      const { instance } = checker(["acct", "other"], () => {
        void instance.cancel();
        return {};
      });
      instance.start();
      await instance.idle();
      await instance.cancel();
      expect((await readCheckHistory()).pending).toBeUndefined();
    }
  });
});
