import { describe, expect, it } from "vitest";
import { SNOWFLAKES } from "@grabberx/shared/lib/post-info";
import type { LibraryEntry, Settings } from "@grabberx/shared/lib/spec";
import { listIdOf, parseListLine } from "@/lib/x-list";
import { changeCheckHistory } from "@/server/check-history";
import { RequestBudget } from "@/server/request-budget";
import type { ProcessResult, StartProcessOptions } from "@/server/runner";
import { UpdateChecker } from "@/server/update-check";
import { fileSandbox, putArchive, settingsOf } from "@/test/kit";

const box = fileSandbox();
const NOW = Date.parse("2026-12-16T12:00:00Z");
const HOUR = 3600_000;
const idAt = (time: number) => ((BigInt(time) - SNOWFLAKES.x.epoch) << SNOWFLAKES.x.shift).toString();

async function account(folder: string, newest: number): Promise<LibraryEntry> {
  await putArchive(box.media, folder, [`twitter${idAt(newest)}_0_1`]);
  return { folder, layout: "byType" };
}

describe("listIdOf", () => {
  it.each([
    ["https://x.com/i/lists/1234567890", "1234567890"],
    ["x.com/i/lists/1234567890?s=20", "1234567890"],
    [" 1234567890 ", "1234567890"],
    ["", ""],
    ["https://x.com/someone", null],
    ["https://evil.example/x.com/i/lists/1", null],
  ])("reads %j", (raw, id) => expect(listIdOf(raw)).toBe(id));
});

describe("parseListLine", () => {
  it("reads a printed file and nothing else", () => {
    expect(parseListLine("Some_One|1834220145123456789|mp4")).toEqual({ author: "some_one", id: BigInt("1834220145123456789"), video: true });
    for (const line of ["", "# skipped", "a|b|jpg", "[twitter][info] x"]) expect(parseListLine(line)).toBeNull();
  });
});

describe("checking through an X List", () => {
  async function check(folders: LibraryEntry[], members: string[], lines: string[], exitCode = 0) {
    const settings: Settings = settingsOf({ mediaRoot: box.media, cookies: { browser: "none" }, xList: "42" });
    const asked: string[] = [];
    const now = () => NOW;
    const checker = new UpdateChecker({
      startProcess: (options: StartProcessOptions) => {
        const url = options.argv.at(-1)!;
        asked.push(url);
        const out = url.endsWith("/members") ? members.map((name) => `https://x.com/${name}`) : url.includes("/i/lists/") ? lines : [];
        const done = new Promise<ProcessResult>((resolve) =>
          setImmediate(() => {
            for (const line of out) options.onRaw("stdout", line);
            resolve({ exitCode: url.endsWith("/42") ? exitCode : 0 });
          }),
        );
        return { pid: 1, done, stop: async () => {} };
      },
      listAccounts: async () => folders,
      listRuns: async () => [],
      getSettings: async () => settings,
      isActive: () => false,
      pauseAccount: async () => {},
      now,
      budget: new RequestBudget(now, () => 0),
      sleep: async () => {},
    });
    checker.start();
    await checker.idle();
    const state = checker.snapshot();
    return { asked, results: state.status === "done" ? Object.fromEntries(state.results.map((r) => [r.folder, r])) : {} };
  }

  it("answers for the accounts on it, and asks the others, or everyone when it did not reach back far enough", async () => {
    {
      const day = 24 * HOUR;
      const folders = [await account("busy", NOW - day), await account("quiet", NOW - day), await account("absent", NOW - day), await account("overdue", NOW - day)];
      await changeCheckHistory((history) => {
        const recent = { checkedAt: NOW - 2 * HOUR, directAt: NOW - 2 * HOUR };
        history.accounts = { busy: recent, quiet: recent, absent: recent, overdue: { checkedAt: NOW - HOUR, directAt: NOW - 8 * day } };
      });
      const older = Array.from({ length: 20 }, (_, i) => `someone|${idAt(NOW - 3 * HOUR - i)}|jpg`);
      const { asked, results } = await check(
        folders,
        ["Busy", "quiet", "overdue"],
        [`Busy|${idAt(NOW - HOUR)}|jpg`, `Busy|${idAt(NOW - HOUR)}|mp4`, ...older],
      );
      expect(results.busy).toMatchObject({ state: "stale", newFiles: 2 });
      expect(results.quiet).toMatchObject({ state: "current" });
      // Not on the List, and last asked directly over a week ago.
      expect(asked.map((url) => url.replace("https://x.com/", "")).sort()).toEqual(["absent/media", "i/lists/42", "i/lists/42/members", "overdue/media"]);
    }

    {
      const folders = [await account("one", NOW - 48 * HOUR), await account("two", NOW - 48 * HOUR)];
      await changeCheckHistory((history) => {
        const then = { checkedAt: NOW - 30 * HOUR, directAt: NOW - 30 * HOUR };
        history.accounts = { one: then, two: then };
        delete history.members;
      });
      const { asked } = await check(folders, ["one", "two"], [`someone|${idAt(NOW - HOUR)}|jpg`], 4);
      expect(asked.filter((url) => url.endsWith("/media"))).toHaveLength(2);
    }
  });
});
