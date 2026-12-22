import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { ApiError } from "./api";
import { fileKey, PART_SUFFIX } from "./file-key";
import { NO_THUMBS, saveAllThumbs, STOPPED_THUMBS, ThumbEngine, thumbsLine } from "./thumb-engine";
import type { SaveCondition, ThumbStore } from "./thumb-engine";

const session = { baseUrl: "http://pc:3211", token: "t" };
const KEEP_UP = { keepUp: true, saving: false };
const ONCE = { keepUp: false, saving: true };

const file = (n: number, v = "v1"): OfflineIndexFile => ({
  id: `a/${n}.jpg`,
  account: "a",
  folder: "",
  filename: `${n}.jpg`,
  kind: "image",
  size: 100,
  mtime: n,
  v,
});
const files = (count: number) => Array.from({ length: count }, (_, n) => file(n + 1));

/** A PC and a disk in memory. `statuses` says what the PC answers for a file, by name. */
function world(before: { disk?: string[]; statuses?: Record<string, number> } = {}) {
  const disk = new Set(before.disk);
  const asked: string[] = [];
  const pc = { reachable: true, free: 10 * 1024 ** 3, condition: null as SaveCondition | null, statuses: before.statuses ?? {}, hold: null as Promise<void> | null };
  const statusOf = (url: string) => pc.statuses[new URL(url).searchParams.get("path")!] ?? 200;
  const store: ThumbStore = {
    list: () => [...disk],
    async transfer(name, url, _headers, signal) {
      await pc.hold;
      if (!pc.reachable || signal.aborted) throw new Error("no route");
      asked.push(new URL(url).searchParams.get("path")!);
      if (statusOf(url) >= 300) throw new Error(`HTTP ${statusOf(url)}`);
      disk.add(name);
    },
    rename(name, to) {
      disk.delete(name);
      disk.add(to);
    },
    remove: (name) => void disk.delete(name),
    uri: (name) => `file:///thumbs/${name}`,
    freeBytes: () => pc.free,
  };
  const needPc = () => {
    if (!pc.reachable) throw new ApiError("unreachable", "Can't reach your PC.");
  };
  const told = { savedAll: vi.fn(), revoked: vi.fn(), unreachable: vi.fn() };
  const engine = new ThumbEngine({
    session,
    store,
    pc: {
      check: async () => needPc(),
      probe: async (_session, url) => {
        needPc();
        return { status: statusOf(url) };
      },
    },
    onSavedAll: told.savedAll,
    onRevoked: told.revoked,
    onUnreachable: told.unreachable,
    blockedBy: () => pc.condition,
  });
  engine.load();
  engine.start();
  engines.push(engine);
  return { engine, disk, asked, pc, told };
}

const engines: ThumbEngine[] = [];
const settle = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
const names = (...wanted: OfflineIndexFile[]) => wanted.map(fileKey).sort();

beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
  vi.useRealTimers();
});

describe("saving thumbnails", () => {
  it("saves nothing until it is asked to", async () => {
    const { engine, asked } = world();
    engine.setFiles(files(3));
    await settle();
    expect(asked).toEqual([]);
    expect(engine.snapshot()).toMatchObject({ done: 0, total: 3, working: false, waiting: null });
  });

  it("saves all of them once, skips those already here, and says when it is done", async () => {
    const { engine, asked, disk, told } = world({ disk: [fileKey(file(1)), `${fileKey(file(2))}${PART_SUFFIX}`] });
    engine.setFiles(files(40));
    engine.setWants(ONCE);
    await settle();
    expect(asked).toHaveLength(39);
    expect(asked).not.toContain("1.jpg");
    expect([...disk].sort()).toEqual(names(...files(40)));
    expect(engine.thumbUri(file(7))).toBe(`file:///thumbs/${fileKey(file(7))}`);
    expect(told.savedAll).toHaveBeenCalledTimes(1);
    engine.setWants({ keepUp: false, saving: false });
    engine.setFiles(files(41));
    await settle();
    expect(asked).toHaveLength(39);
  });

  it("keeps them up to date: new files get theirs, and those of files that left go", async () => {
    const { engine, disk } = world();
    engine.setFiles([file(1), file(2)]);
    engine.setWants(KEEP_UP);
    await settle();
    engine.setFiles([file(2, "v2"), file(3)]);
    await settle();
    expect([...disk].sort()).toEqual(names(file(2, "v2"), file(3)));
    engine.forget([file(3)]);
    expect([...disk]).toEqual(names(file(2, "v2")));
  });

  it("never takes an empty list for a library that is gone", async () => {
    const { engine, disk } = world({ disk: [fileKey(file(1))] });
    engine.setFiles([]);
    await settle();
    expect(disk.size).toBe(1);
  });

  it("goes on by itself where it stopped once the PC is back", async () => {
    const { engine, pc, asked, told } = world();
    engine.setFiles(files(30));
    pc.reachable = false;
    engine.setWants(ONCE);
    await settle();
    expect(engine.snapshot().waiting).toBe("pc");
    expect(told.unreachable).toHaveBeenCalled();
    pc.reachable = true;
    engine.nudge();
    await settle();
    expect(asked).toHaveLength(30);
    expect(told.savedAll).toHaveBeenCalledTimes(1);
  });

  it("stops at once, keeps what it has, and doesn't start again by itself", async () => {
    const { engine, pc, disk, asked } = world();
    let release = () => {};
    engine.setFiles(files(100));
    engine.setWants(saveAllThumbs(NO_THUMBS));
    pc.hold = new Promise((resolve) => (release = resolve));
    await settle(400);
    expect(engine.snapshot().working).toBe(true);
    engine.setWants(STOPPED_THUMBS);
    release();
    await settle(60_000);
    expect(asked).toEqual([]);
    expect([...disk].filter((name) => name.endsWith(PART_SUFFIX))).toEqual([]);
    expect(engine.snapshot()).toMatchObject({ working: false, waiting: null });
  });

  it("waits for a charger only by itself, never for someone who asked now", async () => {
    const { engine, pc, asked } = world();
    pc.condition = "charging";
    engine.setBatterySaving(true);
    engine.setFiles(files(2));
    engine.setWants(KEEP_UP);
    await settle();
    expect(engine.snapshot().waiting).toBe("battery");
    engine.setBatterySaving(false);
    await settle();
    expect(engine.snapshot().waiting).toBe("charging");
    expect(asked).toEqual([]);
    engine.setWants({ keepUp: true, saving: true });
    await settle();
    expect(asked).toHaveLength(2);
    engine.setWants(KEEP_UP);
    pc.condition = null;
    engine.setFiles(files(3));
    await settle();
    expect(asked).toHaveLength(3);
  });

  it("does nothing in the background, whoever asked", async () => {
    const { engine, asked } = world();
    engine.setForeground(false);
    engine.setFiles(files(2));
    engine.setWants(ONCE);
    await settle();
    expect(asked).toEqual([]);
    engine.setForeground(true);
    await settle();
    expect(asked).toHaveLength(2);
  });

  it("leaves a file the PC has no thumbnail of for a while, and finishes without it", async () => {
    const { engine, pc, asked, told } = world({ statuses: { "2.jpg": 404 } });
    engine.setFiles(files(3));
    engine.setWants({ keepUp: true, saving: true });
    await settle();
    expect(told.savedAll).toHaveBeenCalledTimes(1);
    expect(engine.snapshot()).toMatchObject({ done: 2, total: 3, failed: 1 });
    pc.statuses = {};
    await settle(31 * 60_000);
    expect(asked.filter((name) => name === "2.jpg")).toHaveLength(2);
    expect(engine.snapshot()).toMatchObject({ done: 3, failed: 0 });
  });

  it("says why it can't go on: an older PC, a full phone, a phone the PC no longer knows", async () => {
    const old = world({ statuses: { "1.jpg": 403 } });
    old.engine.setFiles([file(1)]);
    old.engine.setWants(ONCE);
    const full = world();
    full.pc.free = 0;
    full.engine.setFiles([file(1)]);
    full.engine.setWants(ONCE);
    const gone = world({ statuses: { "1.jpg": 401 } });
    gone.engine.setFiles([file(1)]);
    gone.engine.setWants(ONCE);
    await settle();
    expect(old.engine.snapshot().waiting).toBe("outdated");
    expect(full.engine.snapshot().waiting).toBe("storage");
    expect(gone.told.revoked).toHaveBeenCalledTimes(1);
  });
});

describe("what the buttons mean", () => {
  it("turns on keeping up with the first tap only", () => {
    expect(saveAllThumbs(NO_THUMBS)).toEqual({ keepUp: true, saving: true });
    expect(saveAllThumbs(STOPPED_THUMBS)).toEqual({ keepUp: false, saving: true });
  });

  it("is said on two lines, always", () => {
    const base = { done: 2, total: 3, failed: 0, working: false, waiting: null };
    expect(thumbsLine(base, false, "16 KB", true)).toBe("2 of 3, 16 KB\nThe rest load as you scroll.");
    expect(thumbsLine({ ...base, waiting: "pc" }, true, "16 KB", true)).toBe("2 of 3, 16 KB\nGoes on once the PC can be reached.");
    expect(thumbsLine({ ...base, working: true }, true, "16 KB", true)).toBe("2 of 3, 16 KB\nSaving. You can leave grabberX meanwhile.");
    expect(thumbsLine({ ...base, working: true }, true, "16 KB", false)).toBe("2 of 3, 16 KB\nSaving while grabberX is open.");
    expect(thumbsLine({ ...base, failed: 1 }, false, "16 KB", true)).toBe("2 of 3, 16 KB\nThe PC has none for 1 for now.");
    expect(thumbsLine({ ...base, done: 3 }, false, "24 KB", true)).toBe("All 3, 24 KB\nNothing left to save.");
  });
});
