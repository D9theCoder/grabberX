import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobSpec, makeSandbox, runOf } from "@/test/kit";
import { failedRunTargets, prepareRunAgain } from "@/server/run-commands";
import { runsForFolder } from "@/lib/update-spec";
import type { Sandbox } from "@/test/kit";
import {
  claimQueueLock,
  getSettings,
  holdLock,
  isConfigured,
  queueLockAddress,
  listRuns,
  readJsonFile,
  renameFolderInRuns,
  saveRun,
  saveSettings,
  setAccountPaused,
  updatePausedAccounts,
  writeAtomic,
} from "@/server/store";

let box: Sandbox;

beforeEach(async () => {
  box = await makeSandbox();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await box.remove();
});

const settingsPath = () => join(box.home, "settings.json");

describe("writeAtomic", () => {
  it("replaces the file whole and leaves no temp file behind, durable or not", async () => {
    const file = join(box.home, "deep", "state.json");
    await writeAtomic(file, "one");
    await writeAtomic(file, "two", { durable: true });
    expect(await readFile(file, "utf8")).toBe("two");
    expect(await readdir(join(box.home, "deep"))).toEqual(["state.json"]);
  });

  it("gives every write its own temp name, so writes at once never share one", async () => {
    const file = join(box.home, "busy.json");
    await Promise.all(Array.from({ length: 20 }, (_, index) => writeAtomic(file, `value ${index}`)));
    expect(await readFile(file, "utf8")).toMatch(/^value \d+$/);
    expect(await readdir(box.home)).toEqual(["busy.json"]);
  });
});

describe("readJsonFile", () => {
  it("tells a missing file from a damaged one and from one that can't be opened", async () => {
    expect(await readJsonFile(join(box.home, "none.json"))).toEqual({ kind: "missing" });
    await writeFile(join(box.home, "zeros.json"), Buffer.alloc(64));
    expect(await readJsonFile(join(box.home, "zeros.json"))).toEqual({ kind: "damaged" });
    await writeFile(join(box.home, "empty.json"), "");
    expect(await readJsonFile(join(box.home, "empty.json"))).toEqual({ kind: "damaged" });
    await mkdir(join(box.home, "folder.json"));
    expect((await readJsonFile(join(box.home, "folder.json"))).kind).toBe("busy");
    await writeFile(join(box.home, "ok.json"), '{"a":1}');
    expect(await readJsonFile(join(box.home, "ok.json"))).toEqual({ kind: "ok", value: { a: 1 } });
  });
});

describe("settings", () => {
  it("puts the last saved settings back when settings.json is found damaged, and keeps the damaged file", async () => {
    await saveSettings({ mediaRoot: box.media, pausedAccounts: ["alice"] });
    await writeFile(settingsPath(), Buffer.alloc(128));

    const settings = await getSettings();
    expect(settings.mediaRoot).toBe(box.media);
    expect(settings.pausedAccounts).toEqual(["alice"]);
    expect((await readdir(box.home)).some((name) => name.startsWith("settings.json.damaged-"))).toBe(true);

    // A save after that builds on the recovered settings, not on the defaults.
    await setAccountPaused("bob", true);
    expect(JSON.parse(await readFile(settingsPath(), "utf8")).pausedAccounts).toEqual(["alice", "bob"]);
  });

  it("with no saved copy, moves the damaged file aside and asks for setup again instead of saving the defaults over it", async () => {
    await writeFile(settingsPath(), "{ half a file");
    expect(await isConfigured()).toBe(true);

    expect((await getSettings()).pausedAccounts).toEqual([]);
    expect(await isConfigured()).toBe(false);
    const aside = (await readdir(box.home)).find((name) => name.startsWith("settings.json.damaged-"));
    expect(await readFile(join(box.home, aside!), "utf8")).toBe("{ half a file");
  });

  it("refuses to save over settings that can't be read right now", async () => {
    await mkdir(settingsPath());
    await expect(saveSettings({ concurrency: 2 })).rejects.toThrow("couldn't be read just now");
    // Pages still render from the defaults meanwhile.
    expect((await getSettings()).concurrency).toBe(1);
  });

  it("keeps every change when several saves overlap", async () => {
    await saveSettings({ mediaRoot: box.media });
    await Promise.all([
      setAccountPaused("a", true),
      saveSettings({ concurrency: 2 }),
      setAccountPaused("b", true),
      updatePausedAccounts((current) => [...current, "c"]),
      saveSettings({ groupPosts: false }),
    ]);
    const saved = await getSettings();
    expect(saved.pausedAccounts).toEqual(["a", "b", "c"]);
    expect(saved.concurrency).toBe(2);
    expect(saved.groupPosts).toBe(false);
  });

  it("applies a pause list change to the list as it is when written", async () => {
    await saveSettings({ mediaRoot: box.media, pausedAccounts: ["old"] });
    const rename = updatePausedAccounts((current) => current.map((name) => (name === "old" ? "new" : name)));
    const pause = setAccountPaused("other", true);
    await Promise.all([rename, pause]);
    expect((await getSettings()).pausedAccounts).toEqual(["new", "other"]);
  });
});

describe("queue lock", () => {
  it("is refused while a live process holds it", async () => {
    const address = queueLockAddress(join(box.root, "lock-a"));
    const first = await holdLock(address);
    expect(typeof first).toBe("object");
    expect(await holdLock(address)).toBe("taken");
    if (typeof first === "object" && !(first instanceof Error)) await new Promise((resolve) => first.close(resolve));
    const again = await holdLock(address);
    expect(typeof again === "object" && !(again instanceof Error)).toBe(true);
    if (typeof again === "object" && !(again instanceof Error)) await new Promise((resolve) => again.close(resolve));
  });

  it.skipIf(process.platform === "win32")("takes over a socket left behind by a process that crashed", async () => {
    const address = queueLockAddress(join(box.root, "lock-b"));
    await writeFile(address, "");
    try {
      const held = await holdLock(address);
      expect(typeof held === "object" && !(held instanceof Error)).toBe(true);
      if (typeof held === "object" && !(held instanceof Error)) await new Promise((resolve) => held.close(resolve));
    } finally {
      await rm(address, { force: true });
    }
  });

  it("isn't fooled by a saved process id that belongs to another live process now", async () => {
    // Pid 1 is always alive, as a reused id after a reboot would be.
    await writeFile(join(box.home, "queue.lock"), "1\n");
    expect(await claimQueueLock()).toBe(true);
    expect((await readFile(join(box.home, "queue.lock"), "utf8")).trim()).toBe(String(process.pid));
    // The same process asking again keeps it.
    expect(await claimQueueLock()).toBe(true);
  });
});

describe("renameFolderInRuns", () => {
  it("moves the folder's runs and retires those of a deleted account that had the new name", async () => {
    // alice's folder A was deleted; her runs stay in History and are newer than bob's.
    await saveRun(runOf("2026-12-10T09-00-00_A", jobSpec({ account: "alice", folder: "A" }), { status: "failed" }));
    await saveRun(runOf("2026-12-01T09-00-00_B", jobSpec({ account: "bob", folder: "B" })));

    expect(await renameFolderInRuns("B", "A")).toBe(1);

    const runs = await listRuns(Number.MAX_SAFE_INTEGER);
    expect(runsForFolder("A", runs).map((run) => run.spec.account)).toEqual(["bob"]);
    expect(runsForFolder("B", runs)).toEqual([]);
    const alice = runs.find((run) => run.spec.account === "alice")!;
    expect(alice.folderRetired).toEqual(expect.any(String));
    // Neither Retry failed nor Run again brings alice back into bob's folder.
    expect(failedRunTargets(runs)).toEqual([]);
    expect(await prepareRunAgain(alice.id)).toMatchObject({ ok: false });
  });

  it("retires nothing on a rename that only changes the case of the name", async () => {
    await saveRun(runOf("2026-12-01T09-00-00_Bob", jobSpec({ account: "bob", folder: "Bob" })));
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      expect(await renameFolderInRuns("Bob", "bob")).toBe(1);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    const [run] = await listRuns(Number.MAX_SAFE_INTEGER);
    expect(run).toMatchObject({ spec: { folder: "bob" } });
    expect(run!.folderRetired).toBeUndefined();
  });
});
