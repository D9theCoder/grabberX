import { describe, expect, it } from "vitest";
import { SNOWFLAKES } from "@grabberx/shared/lib/post-info";
import type { JobSpec, LibraryEntry, Settings } from "@grabberx/shared/lib/spec";
import { folderKey } from "@/lib/update-spec";
import type { ListSweep } from "@/lib/x-list";
import type { AccountCheck } from "@/server/check-history";
import { Scheduler } from "@/server/scheduler";
import { deferred, settingsOf } from "@/test/kit";

const NOW = Date.parse("2026-12-16T09:00:00Z");
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const idAt = (time: number) => (BigInt(time) - SNOWFLAKES.x.epoch) << SNOWFLAKES.x.shift;

interface Account {
  checked?: AccountCheck;
  /** Opened daily. */
  loved?: boolean;
  /** Time between its posts. */
  gap: number;
  /** Its stories were downloaded, from Instagram. */
  stories?: boolean;
}

/** Runs one pass and returns the accounts it updated, in order. */
async function pass(accounts: Record<string, Account>, overrides: Partial<Settings> = {}, sweep?: ListSweep) {
  const schedule = { enabled: true, frequency: { kind: "daily" as const, time: "09:00" } };
  const settings = { ...settingsOf(overrides), schedule };
  const queued: string[] = [];
  const remembered: string[] = [];
  const planned = deferred();
  const scheduler: Scheduler = new Scheduler({
    getSettings: async () => settings,
    getState: async () => ({ nextDueAt: new Date(NOW - 1000).toISOString(), frequency: "daily:09:00" }),
    saveState: async () => {},
    listAccounts: async () => Object.keys(accounts).map((folder) => ({ folder, layout: "byType" }) as LibraryEntry),
    listRuns: async () => [],
    sourcesOf: async (_root, folders) => new Map(folders.map((folder) => [folderKey(folder), accounts[folder]!.stories ? { sites: ["instagram"], source: { site: "instagram", account: folder }, guessed: false, stories: true } : { sites: ["x"], source: { site: "x", account: folder }, guessed: false }])),
    readArchiveTip: async () => ({ tweetId: idAt(NOW - 2 * DAY).toString() }),
    readPostTimes: async (_root, folder) => Array.from({ length: 10 }, (_, i) => NOW - HOUR - i * accounts[folder]!.gap),
    checkHistory: async () => ({
      accounts: Object.fromEntries(Object.entries(accounts).map(([folder, { checked = {} }]) => [folder, checked])),
      opens: Object.fromEntries(Object.entries(accounts).flatMap(([folder, { loved }]) => (loved ? [[folder, { count: 20, at: NOW }]] : []))),
    }),
    perWindow: async () => 100,
    ...(sweep ? { sweep: async () => sweep } : {}),
    remember: async (folder) => void remembered.push(folder),
    activeRuns: () => [],
    findActive: () => undefined,
    enqueue: async (spec: JobSpec) => {
      queued.push(spec.account);
      return { id: spec.account, spec, steps: [], status: "done", stepIndex: 0, counts: { saved: 0, skipped: 0, failed: 0 } };
    },
    waitFor: async () => undefined,
    notify: () => {},
    now: () => new Date(NOW),
  });
  scheduler.start();
  // The pass runs inside the first tick.
  setTimeout(planned.resolve, 50);
  await planned.promise;
  scheduler.stop();
  return { queued, remembered };
}

const at = (ago: number): AccountCheck => ({ checkedAt: NOW - ago, directAt: NOW - ago });

describe("a scheduled pass", () => {
  it("asks daily for stories, however rarely the account posts, unless updates leave them out", async () => {
    const accounts = { quiet: { checked: at(DAY), gap: 60 * DAY }, storied: { checked: at(DAY), gap: 60 * DAY, stories: true }, today: { checked: at(6 * HOUR), gap: 60 * DAY, stories: true } };
    expect((await pass(accounts)).queued).toEqual(["storied"]);
    expect((await pass(accounts, { storyUpdates: "never" })).queued).toEqual([]);
  });

  it("updates the accounts that are due, most worth asking first, also by how often they are opened and by the X List", async () => {
    {
      const accounts = { daily: { checked: at(DAY), gap: DAY }, quiet: { checked: at(DAY), gap: 20 * DAY }, late: { checked: at(5 * DAY), gap: DAY }, fresh: { gap: DAY } };
      expect((await pass(accounts)).queued).toEqual(["fresh", "late", "daily"]);
      expect((await pass(accounts, { skipQuietAccounts: false })).queued).toEqual(["fresh", "late", "daily", "quiet"]);
      expect((await pass(accounts, { pausedAccounts: ["late"] })).queued).toEqual(["fresh", "daily"]);
    }

    {
      const accounts = { plain: { checked: at(DAY), gap: 14 * DAY }, loved: { checked: at(DAY), gap: 14 * DAY, loved: true } };
      expect((await pass(accounts)).queued).toEqual(["loved"]);
      expect((await pass(accounts, { skipQuietAccounts: false })).queued).toEqual(["loved", "plain"]);
    }

    {
      const accounts = { none: { checked: at(DAY), gap: DAY }, posted: { checked: at(HOUR), gap: 20 * DAY } };
      const files = [{ author: "posted", id: idAt(NOW - HOUR), video: false }];
      const sweep = { files, members: new Set(["none", "posted"]), coveredSince: NOW - 3 * DAY };
      expect(await pass(accounts, { xList: "42" }, sweep)).toEqual({ queued: ["posted"], remembered: ["none"] });
    }
  });
});
