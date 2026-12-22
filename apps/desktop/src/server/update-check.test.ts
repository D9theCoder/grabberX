import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import type { LibraryEntry, RunEvent, Settings } from "@grabberx/shared/lib/spec";
import { checkSteps } from "@grabberx/shared/lib/command";
import { NEW_FILES_CAP } from "@/lib/update-check";
import type { ProcessResult, StartProcessOptions } from "@/server/runner";
import { changeCheckHistory, readCheckHistory } from "@/server/check-history";
import { rememberSources } from "@/server/gallery-state";
import { RequestBudget } from "@/server/request-budget";
import { UpdateChecker } from "@/server/update-check";
import { countOpen, renameInCheckHistory } from "@/server/update-priority";
import { checkStore, dropCheckResult, waitingOf } from "@/server/update-check-store";
import { makeSandbox, put, putArchive, settingsOf } from "@/test/kit";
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
const skipped: RunEvent = { t: "file", kind: "skipped", path: "b.jpg" };
const error = (line: string): RunEvent => ({ t: "log", level: "error", line });

function checker(
  folders: string[],
  script: (options: StartProcessOptions) => { events?: RunEvent[]; exitCode?: number } = () => ({}),
  active: string[] = [],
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
      await rememberSources(folders.map((folder) => ({ folder, source: { site: "x", account: folder } })));
      return folders.map((folder) => ({ folder, layout: "byType" }) as LibraryEntry);
    },
    listRuns: async () => [],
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

const realArchive = () => join(box.media, "acct", "archive.sqlite3");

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

  it("waits as long as the site asks, then goes on with the same account", async () => {
    await withPosts("acct", "other");
    let limited = false;
    const { instance, calls, time } = checker(["acct", "other"], () => {
      if (limited) return {};
      limited = true;
      return { events: [limit] };
    });
    expect((await resultsAfter(instance)).map((result) => result.state)).toEqual(["current", "current"]);
    expect(askedOf(calls)).toEqual(["acct", "acct", "other"]);
    expect(time.slept).toEqual([600_000]);
  });

  it("gives up on a site that keeps saying no", async () => {
    await withPosts("acct", "other");
    const { instance, calls } = checker(["acct", "other"], () => ({ events: [limit] }));
    expect((await resultsAfter(instance)).map((result) => result.state)).toEqual(["unknown", "unknown"]);
    expect(calls).toHaveLength(3);
  });

  it("starts with the accounts asked longest ago, and remembers when each was asked", async () => {
    await withPosts("acct", "never", "other");
    await changeCheckHistory((history) => {
      history.accounts = { acct: { checkedAt: NOW - 1000 }, other: { checkedAt: NOW - 9000 } };
    });
    const { instance, calls } = checker(["acct", "never", "other"]);
    await resultsAfter(instance);
    expect(askedOf(calls)).toEqual(["never", "other", "acct"]);
    const { accounts, pending } = await readCheckHistory();
    expect(accounts.acct).toEqual({ checkedAt: NOW, directAt: NOW });
    expect(pending).toBeUndefined();
  });

  it("puts an account that is opened often before one that waited a little longer", async () => {
    await withPosts("acct", "other");
    for (let day = 9; day >= 0; day--) await countOpen("acct", NOW - day * 24 * 3600_000);
    await changeCheckHistory((history) => {
      history.accounts = { acct: { checkedAt: NOW - 8 * 3600_000 }, other: { checkedAt: NOW - 12 * 3600_000 } };
    });
    const { instance, calls } = checker(["acct", "other"]);
    await resultsAfter(instance);
    expect(askedOf(calls)).toEqual(["acct", "other"]);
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

  it("keeps an account's times and openings when it is renamed", async () => {
    await countOpen("acct", NOW);
    await changeCheckHistory((history) => {
      history.accounts = { acct: { checkedAt: NOW } };
    });
    await renameInCheckHistory("acct", "renamed");
    expect(await readCheckHistory()).toMatchObject({ accounts: { renamed: { checkedAt: NOW } }, opens: { renamed: { count: 1, at: NOW } } });
    expect(Object.keys((await readCheckHistory()).accounts)).toEqual(["renamed"]);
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

  it("goes on after a restart with the accounts that were left", async () => {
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
  });

  it("leaves nothing to go on with once it is stopped", async () => {
    const { instance } = checker(["acct", "other"], () => {
      void instance.cancel();
      return {};
    });
    instance.start();
    await instance.idle();
    await instance.cancel();
    expect((await readCheckHistory()).pending).toBeUndefined();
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
