import { describe, expect, it } from "vitest";
import { SNOWFLAKES } from "@grabberx/shared/lib/post-info";
import type { JobSpec, LibraryEntry, Settings } from "@grabberx/shared/lib/spec";
import { folderKey } from "@/lib/update-spec";
import type { ListSweep } from "@/lib/x-list";
import type { AccountCheck } from "@/server/check-history";
import { Scheduler } from "@/server/scheduler";
import { deferred, jobSpec, runOf, settingsOf } from "@/test/kit";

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
  /** What its last download took, from Instagram. */
  took?: NonNullable<JobSpec["content"]>;
}

/** Runs one pass and returns the accounts it updated, in order. */
async function pass(accounts: Record<string, Account>, overrides: Partial<Settings> = {}, sweep?: ListSweep, { hours = 0, room = 100 } = {}) {
  const schedule = { enabled: true, frequency: { kind: "everyHours" as const, hours: hours || 24 } };
  const settings = { ...settingsOf(overrides), schedule };
  const queued: string[] = [];
  const remembered: string[] = [];
  const planned = deferred();
  const scheduler: Scheduler = new Scheduler({
    getSettings: async () => settings,
    getState: async () => ({ nextDueAt: new Date(NOW - 1000).toISOString(), frequency: `every:${hours || 24}` }),
    saveState: async () => {},
    listAccounts: async () => Object.keys(accounts).map((folder) => ({ folder, layout: "byType" }) as LibraryEntry),
    listRuns: async () => Object.entries(accounts).flatMap(([folder, { took, checked }]) => (took ? [runOf(`2026-01-01T09-00-00_${folder}`, jobSpec({ site: "instagram", account: folder, content: took }), { startedAt: new Date(checked?.checkedAt ?? 0).toISOString() })] : [])),
    sourcesOf: async (_root, folders) => new Map(folders.map((folder) => [folderKey(folder), accounts[folder]!.took ? { sites: ["instagram"], source: { site: "instagram", account: folder }, guessed: false } : accounts[folder]!.stories ? { sites: ["instagram"], source: { site: "instagram", account: folder }, guessed: false, stories: true } : { sites: ["x"], source: { site: "x", account: folder }, guessed: false }])),
    readArchiveTip: async () => ({ tweetId: idAt(NOW - 2 * DAY).toString() }),
    readPostTimes: async (_root, folder) => Array.from({ length: 10 }, (_, i) => NOW - HOUR - i * accounts[folder]!.gap),
    checkHistory: async () => ({
      accounts: Object.fromEntries(Object.entries(accounts).map(([folder, { checked = {} }]) => [folder, checked])),
      opens: Object.fromEntries(Object.entries(accounts).flatMap(([folder, { loved }]) => (loved ? [[folder, { count: 20, at: NOW }]] : []))),
    }),
    perWindow: async () => room,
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
const both = (ago: number): AccountCheck => ({ ...at(ago), storiesAt: NOW - ago, storiesTriedAt: NOW - ago });

describe("a scheduled pass", () => {
  it("asks daily for stories, however rarely the account posts, unless updates leave them out", async () => {
    // "evening": looked at a few hours before the nightly pass, and the next one would miss a story from right after.
    const accounts = { quiet: { checked: at(DAY), gap: 60 * DAY }, storied: { checked: both(DAY), gap: 60 * DAY, stories: true }, evening: { checked: both(6 * HOUR), gap: 60 * DAY, stories: true } };
    expect((await pass(accounts)).queued).toEqual(["storied", "evening"]);
    expect((await pass(accounts, {}, undefined, { hours: 6 })).queued).toEqual(["storied"]);
    expect((await pass(accounts, { storyUpdates: "never" })).queued).toEqual([]);
  });

  it("gives every mix of posts, stories and highlights its turn, and none twice in a row", async () => {
    const mixes: Record<string, NonNullable<JobSpec["content"]>> = {
      post: ["posts"], story: ["stories"], highlight: ["highlights"], kept: ["stories", "highlights"], pair: ["posts", "highlights"], both: ["stories", "posts"], all: ["stories", "posts", "highlights"],
    };
    const looked = (ago: number) => Object.fromEntries(Object.entries(mixes).map(([name, took]) => [name, { took, checked: { checkedAt: NOW - ago }, gap: DAY }]));
    expect((await pass(looked(40 * DAY), {}, undefined, { hours: 1 })).queued.sort()).toEqual(Object.keys(mixes).sort());
    expect((await pass(looked(HOUR), {}, undefined, { hours: 1 })).queued).toEqual([]);
  });

  it("keeps the daily looks at stories within the requests of a day, the longest waiting first", async () => {
    const accounts = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`s${index}`, { checked: both(DAY + index * HOUR), gap: 60 * DAY, stories: true }]));
    expect((await pass(accounts)).queued).toHaveLength(60);
    // 30 requests a window, four windows a day, three a check: 40, and each of these takes two.
    const { queued } = await pass(accounts, {}, undefined, { room: 30 });
    expect(queued).toHaveLength(20);
    expect(queued[0]).toBe("s59");
    expect(queued.at(-1)).toBe("s40");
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
