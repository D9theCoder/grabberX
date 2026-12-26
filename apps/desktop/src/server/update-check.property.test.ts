import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import type { LibraryEntry, Run, RunEvent, Settings } from "@grabberx/shared/lib/spec";
import { NEW_FILES_CAP } from "@/lib/update-check";
import type { CheckResult } from "@/lib/update-check";
import { buildUpdateSpec } from "@/lib/update-spec";
import { changeCheckHistory, readCheckHistory } from "@/server/check-history";
import { rememberSources } from "@/server/gallery-state";
import { RequestBudget } from "@/server/request-budget";
import type { ProcessResult } from "@/server/runner";
import { UpdateChecker } from "@/server/update-check";
import { checkStore, dropCheckResult, renameCheckResult } from "@/server/update-check-store";
import { jobSpec, makeSandbox, putArchive, runOf, settingsOf } from "@/test/kit";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const anAccount = fc.record({
  /** What the site would show: so many new files, or why it shows none. */
  truth: fc.oneof({ weight: 5, arbitrary: fc.constantFrom(0, 0, 1, 7, NEW_FILES_CAP - 1, NEW_FILES_CAP, NEW_FILES_CAP + 5) }, { weight: 1, arbitrary: fc.constant("gone" as const) }, { weight: 1, arbitrary: fc.constant("asks to sign in" as const) }),
  is: fc.constantFrom("here", "here", "here", "here", "paused", "downloading"),
  checkedHoursAgo: fc.constantFrom(null, 1, 30, 900),
});
const FAILS = { gone: ["[twitter][error] NotFoundError: Requested user could not be found", 4], "asks to sign in": ["[twitter][error] AuthRequired: authentication required", 16] } as const;

/** The site refuses the calls numbered in `refused` and asks for ten minutes each time. */
holds("a check says of every account what is true of it, or that it could not tell, and asks only what it may", [fc.array(anAccount, { minLength: 1, maxLength: 6 }), fc.uniqueArray(fc.nat(7), { maxLength: 4 })], async (accounts, refused) => {
  const box = await makeSandbox();
  let time = NOW;
  const budget = new RequestBudget(() => time, () => 0);
  try {
    checkStore.state = { status: "idle" };
    checkStore.waiting.clear();
    const byFolder = new Map(accounts.map((account, n) => [`acct${n}`, account]));
    const folders = [...byFolder.keys()];
    const those = (is: string) => folders.filter((folder) => byFolder.get(folder)!.is === is);
    let settings: Settings = settingsOf({ mediaRoot: box.media, galleryDlPath: "gallery-dl", cookies: { browser: "none" }, pausedAccounts: those("paused") });
    for (const folder of folders) await putArchive(box.media, folder, ["twitter2120165612320411776_0_1"]);
    const archives = () => Promise.all(folders.map((folder) => readFile(join(box.media, folder, "archive.sqlite3"), "base64")));
    const before = await archives();
    await changeCheckHistory((history) => {
      for (const [folder, { checkedHoursAgo }] of byFolder) if (checkedHoursAgo !== null) history.accounts[folder] = { checkedAt: NOW - checkedHoursAgo * 3600_000 };
    });

    const calls: string[] = [];
    const problems: string[] = [];
    let refusals = 0;
    let restUntil = 0;
    const checker = new UpdateChecker({
      startProcess: ({ argv, onEvent }) => {
        const folder = /x\.com\/([^/]+)/.exec(argv.at(-1)!)![1]!;
        // Noted and not thrown: the checker would take it for a check that failed.
        if (time < restUntil) problems.push("asked while the site wanted a rest");
        if (refusals >= 3) problems.push("asked a site that kept saying no");
        if (!argv.includes("--no-download")) problems.push("would download");
        if (argv.some((token) => token.replaceAll("\\", "/").includes(`${folder}/archive.sqlite3`))) problems.push("was given the account's own archive");
        const { truth } = byFolder.get(folder)!;
        const events: RunEvent[] = [];
        let exitCode = 0;
        if (refused.includes(calls.push(folder) - 1)) {
          refusals += 1;
          restUntil = time + 600_000;
          events.push({ t: "wait", reason: "rateLimit", seconds: 600, attempt: 0, of: 0 });
        } else if (typeof truth === "number") {
          for (let n = 0; n < truth; n += 1) events.push({ t: "file", kind: "saved", path: `${n}.jpg` });
          // One that is here already.
          events.push({ t: "file", kind: "skipped", path: "old.jpg" });
        } else {
          events.push({ t: "log", level: "error", line: FAILS[truth][0] });
          exitCode = FAILS[truth][1];
        }
        const done = new Promise<ProcessResult>((resolve) => {
          setImmediate(() => {
            for (const event of events) onEvent(event);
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
      isActive: (folder) => those("downloading").includes(folder),
      pauseAccount: async (folder) => {
        settings = { ...settings, pausedAccounts: [...settings.pausedAccounts, folder] };
      },
      now: () => time,
      budget,
      sleep: async (ms) => void (time += ms),
    });
    checker.start();
    await checker.idle();

    expect(problems).toEqual([]);
    const state = checker.snapshot();
    if (state.status !== "done") throw new Error("the check did not finish");
    const results = new Map(state.results.map((result) => [result.folder, result]));
    expect([...results.keys()].sort()).toEqual(those("here"));
    expect(state.results).toHaveLength(results.size);
    for (const [folder, result] of results) {
      const { truth } = byFolder.get(folder)!;
      const givenUp = result.state === "unknown" && result.reason === "The site is limiting requests. Check again later.";
      if (givenUp) expect(refusals).toBe(3);
      else if (truth === 0) expect(result).toEqual({ folder, state: "current" });
      else if (typeof truth === "number") expect(result).toEqual({ folder, state: "stale", newFiles: Math.min(truth, NEW_FILES_CAP), more: truth >= NEW_FILES_CAP });
      else expect(result).toMatchObject({ state: "unknown", reason: truth === "gone" ? expect.stringMatching(/now paused/) : expect.stringMatching(/sign in again/) });
      expect(settings.pausedAccounts.includes(folder), "paused").toBe(!givenUp && truth === "gone");
    }
    // Once each, and once more for each time the site said no.
    const answered = [...results.values()].filter((result) => !(result.state === "unknown" && /limiting/.test(result.reason))).length;
    expect(calls).toHaveLength(answered + refusals);
    const never = calls.findLastIndex((folder) => byFolder.get(folder)!.checkedHoursAgo === null);
    if (refusals === 0 && never >= 0) expect(calls.slice(0, never).every((folder) => byFolder.get(folder)!.checkedHoursAgo === null), "the ones never asked go first").toBe(true);
    expect(await archives(), "the real archives").toEqual(before);
    expect((await readCheckHistory()).pending).toBeUndefined();
    for (const folder of results.keys()) dropCheckResult(folder);
    const after = checker.snapshot();
    expect(after.status === "done" && after.results).toEqual([]);
  } finally {
    await budget.flush();
    await box.remove();
  }
}, { runs: 50, timeout: 60_000 });

holds("the check's answer names only accounts that are in the library now, and has them all again when they are back", [fc.uniqueArray(fc.constantFrom("a", "B", "c", "d", "e"), { minLength: 1 }), fc.uniqueArray(fc.constantFrom("A", "b", "c", "f"))], async (checked, library) => {
  let listed: string[] = library;
  checkStore.waiting.clear();
  checkStore.state = { status: "done", total: checked.length, checked: checked.length, cancelled: false, results: checked.map((folder) => ({ folder, state: "stale", newFiles: 1, more: false })) };
  for (const folder of checked) checkStore.waiting.set(folder.toLowerCase(), { newFiles: 1, more: false });
  const checker = new UpdateChecker({
    startProcess: () => {
      throw new Error("no check runs here");
    },
    listAccounts: async () => listed.map((folder) => ({ folder, layout: "byType" }) as LibraryEntry),
    listRuns: async () => [],
    getSettings: async () => settingsOf({}),
    isActive: () => false,
    pauseAccount: async () => {},
  });
  const state = await checker.present();
  const here = new Set(library.map((folder) => folder.toLowerCase()));
  const kept = checked.filter((folder) => here.has(folder.toLowerCase()));
  expect(state.status === "done" && state.results.map((result) => result.folder)).toEqual(kept);
  // A drive that can't be read lists nothing, and comes back.
  listed = [];
  await checker.present();
  listed = checked;
  const back = await checker.present();
  expect(back.status === "done" && back.results.map((result) => result.folder)).toEqual(checked);
  expect(checkStore.waiting.size).toBe(checked.length);
  checkStore.state = { status: "idle" };
  checkStore.waiting.clear();
});

const aName = fc.constantFrom("ann", "site", "in", "holds", "so", "grabberX", "Singles", "john.doe", "a-b_c");
holds("why an account can't be updated is said of a renamed one as if it had always had that name", [aName, aName, fc.constantFrom("no source", "one post", "The site took too long to answer.")], (from, to, why) => {
  const reasonFor = (folder: string) => {
    if (why.startsWith("The ")) return why;
    const runs = why === "one post" ? [runOf("2026-01-01T00-00-00_one", jobSpec({ site: "url", folder, account: "https://x.com/ann/status/1800000000000000201" }))] : [];
    const built = buildUpdateSpec(folder, { folder, layout: "byType" } as LibraryEntry, runs, settingsOf({}));
    if (built.ok) throw new Error("this account can be updated");
    return built.error;
  };
  checkStore.state = { status: "done", total: 1, checked: 1, cancelled: false, results: [{ folder: from, state: "unknown", reason: reasonFor(from) }] };
  renameCheckResult(from, to);
  expect(checkStore.state.status === "done" && checkStore.state.results).toEqual([{ folder: to, state: "unknown", reason: reasonFor(to) }]);
  checkStore.state = { status: "idle" };
});

/** What a check said last of each account, and what the site would say now. */
const answer = fc.constantFrom("new", "none", "signIn");
holds("checking some accounts again answers for them alone, and a restart shows the same", [fc.array(fc.record({ was: answer, now: answer, again: fc.boolean(), paused: fc.boolean(), ranSince: fc.boolean() }), { minLength: 1, maxLength: 5 })], async (accounts) => {
  const box = await makeSandbox();
  let time = NOW;
  const budget = new RequestBudget(() => time, () => 0);
  try {
    checkStore.waiting.clear();
    const folders = accounts.map((_, n) => `acct${n}`);
    const resultOf = (folder: string, said: string): CheckResult =>
      said === "new" ? { folder, state: "stale", newFiles: 2, more: false } : said === "none" ? { folder, state: "current" } : { folder, state: "unknown", kind: "auth", reason: "The site asked you to sign in again.", page: `https://x.com/${folder}/media` };
    const before = accounts.map(({ was }, n) => resultOf(folders[n]!, was));
    checkStore.state = { status: "done", total: before.length, checked: before.length, cancelled: false, at: NOW - 1000, results: before };
    const again = folders.filter((_, n) => accounts[n]!.again);
    const asked = new Set<string>();
    let runs: Run[] = [];
    const make = () =>
      new UpdateChecker({
        startProcess: ({ argv, onEvent }) => {
          const folder = /x\.com\/([^/]+)/.exec(argv.at(-1)!)![1]!;
          asked.add(folder);
          const { now } = accounts[folders.indexOf(folder)]!;
          const done = new Promise<ProcessResult>((resolve) => {
            setImmediate(() => {
              if (now === "new") for (const path of ["1.jpg", "2.jpg"]) onEvent({ t: "file", kind: "saved", path });
              if (now === "signIn") onEvent({ t: "log", level: "error", line: FAILS["asks to sign in"][0] });
              resolve({ exitCode: now === "signIn" ? 16 : 0 });
            });
          });
          return { pid: 1, done, stop: async () => {} };
        },
        listAccounts: async () => folders.map((folder) => ({ folder, layout: "byType" }) as LibraryEntry),
        listRuns: async () => runs,
        getSettings: async () => settingsOf({ mediaRoot: box.media, galleryDlPath: "gallery-dl", cookies: { browser: "none" }, pausedAccounts: folders.filter((_, n) => accounts[n]!.paused) }),
        isActive: () => false,
        pauseAccount: async () => {},
        now: () => time,
        budget,
        // A wait that leaves the clock where it was would never end.
        sleep: async (ms) => void (time += ms),
      });
    for (const folder of folders) await putArchive(box.media, folder, ["twitter2120165612320411776_0_1"]);
    await rememberSources(folders.map((folder) => ({ folder, source: { site: "x", account: folder } })));

    const checker = make();
    checker.recheck(again);
    await checker.idle();
    // A paused one too: the user picked it.
    expect([...asked].sort()).toEqual(again);
    const expected = accounts.map(({ was, now, again: wanted }, n) => resultOf(folders[n]!, wanted ? now : was));
    const results = () => (checkStore.state.status === "done" ? [...checkStore.state.results].sort((a, b) => a.folder.localeCompare(b.folder)) : checkStore.state);
    expect(results()).toEqual(expected);
    if (again.length === 0) return;

    // Waits for the save, which is queued before it.
    await changeCheckHistory(() => {});
    runs = accounts.flatMap(({ ranSince }, n) => (ranSince ? [{ ...runOf(`2026-12-16T13-00-00_${folders[n]}`, jobSpec({ account: folders[n]! })), status: "done" as const, startedAt: new Date(NOW + 1000).toISOString(), endedAt: new Date(NOW + 2000).toISOString() }] : []));
    checkStore.state = { status: "idle" };
    checkStore.waiting.clear();
    const restarted = make();
    await restarted.resume();
    expect(restarted.snapshot()).toMatchObject({ status: "done", at: NOW });
    expect(results()).toEqual(expected.filter((_, n) => !accounts[n]!.ranSince));
  } finally {
    await budget.flush();
    await box.remove();
  }
}, { runs: 25 });
