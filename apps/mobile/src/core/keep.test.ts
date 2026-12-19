import { afterEach, describe, expect, it } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { DEFAULT_KEEP, keepAccount, keepPlan, noteOpened, parseKeep, pinFiles } from "./keep";
import type { KeepPrefs } from "./keep";
import { KeepEngine } from "./keep-engine";
import type { KeepSource, KeepStore } from "./keep-engine";
import { fileKey } from "./offline-plan";

const MB = 1024 * 1024;

const file = (account: string, n: number, over: Partial<OfflineIndexFile> = {}): OfflineIndexFile => ({
  id: `${account}/${n}_1.jpg`,
  account,
  folder: "",
  filename: `${n}_1.jpg`,
  kind: "image",
  size: MB,
  mtime: 0,
  v: "v1",
  ...over,
});

const prefs = (change: Partial<KeepPrefs>): KeepPrefs => ({ ...DEFAULT_KEEP, ...change });
const ids = (plan: ReturnType<typeof keepPlan>) => plan.wanted.map(({ file: item, reason }) => `${item.id}:${reason}`);

describe("keepPlan", () => {
  const files = [file("a", 1), file("a", 2), file("a", 3, { kind: "video" }), file("b", 4), file("b", 5)];

  it("takes pinned files first, then favorites, then whole accounts, each once", () => {
    const plan = keepPlan(
      files,
      prefs({ pinned: { "b/4_1.jpg": 1 }, favorites: true, accounts: { A: { media: "images", newest: 1 } } }),
      (item) => item.id === "b/5_1.jpg" || item.id === "b/4_1.jpg",
    );
    expect(ids(plan)).toEqual(["b/4_1.jpg:pinned", "b/5_1.jpg:favorite", "a/2_1.jpg:account"]);
  });

  it("keeps the most recently opened files within their room, and lets the rest go", () => {
    const opened = { "a/1_1.jpg": 1, "a/2_1.jpg": 3, "b/4_1.jpg": 2, "z/gone.jpg": 9 };
    const plan = keepPlan(files, prefs({ opened, openedLimitMB: 2 }), () => false);
    expect(ids(plan)).toEqual(["a/2_1.jpg:opened", "b/4_1.jpg:opened"]);
    // A file missing from today's list is neither kept nor forgotten.
    expect(plan.letGo).toEqual(["a/1_1.jpg"]);
  });

  it("notes an opened file only when that kind is kept, and pins and account rules change as asked", () => {
    const video = file("a", 3, { kind: "video" });
    expect(noteOpened(prefs({ autoOpened: "images" }), video, 5).opened).toEqual({});
    expect(noteOpened(prefs({ autoOpened: "both" }), video, 5).opened).toEqual({ [video.id]: 5 });
    const pinned = pinFiles(prefs({ opened: { [video.id]: 1 } }), [video.id], true, 7);
    expect(pinned.pinned).toEqual({ [video.id]: 7 });
    expect(pinFiles(pinned, [video.id], false, 8)).toMatchObject({ pinned: {}, opened: {} });
    const kept = keepAccount(prefs({ accounts: { Alice: { media: "both", newest: null } } }), "alice", { media: "videos", newest: 10 });
    expect(kept.accounts).toEqual({ alice: { media: "videos", newest: 10 } });
    expect(keepAccount(kept, "ALICE", null).accounts).toEqual({});
  });

  it("reads saved choices, and falls back for anything it doesn't understand", () => {
    expect(parseKeep({ autoOpened: "sideways", workers: 99, accounts: { a: { media: "both", newest: -1 }, b: { media: 1 } } })).toEqual({
      ...DEFAULT_KEEP,
      accounts: { a: { media: "both", newest: null } },
    });
  });
});

describe("KeepEngine", () => {
  let engine: KeepEngine | null = null;
  afterEach(async () => {
    await engine?.stop();
    engine = null;
  });

  function world(source: (item: OfflineIndexFile) => KeepSource) {
    const disk = new Map<string, number>();
    const asked: string[] = [];
    const store: KeepStore = {
      list: () => [...disk.keys()],
      size: (name) => disk.get(name) ?? 0,
      async transfer(name, url) {
        asked.push(url);
        disk.set(name, MB);
        return MB;
      },
      async copyFrom(uri, name) {
        asked.push(uri);
        disk.set(name, MB);
        return MB;
      },
      rename(name, to) {
        disk.set(to, disk.get(name)!);
        disk.delete(name);
      },
      remove: (name) => void disk.delete(name),
      uri: (name) => `file:///kept/${name}`,
      freeBytes: () => 10 * 1024 * MB,
    };
    engine = new KeepEngine({ store, sourceOf: source });
    return { disk, asked, engine };
  }

  const until = async (check: () => boolean) => {
    for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(check()).toBe(true);
  };

  it("saves what is wanted from the PC or from Drive, and removes what no longer is", async () => {
    const a = file("a", 1);
    const b = file("a", 2);
    const { disk, asked, engine: keep } = world((item) =>
      item === a ? { kind: "url", uri: "http://pc/a", headers: {} } : { kind: "content", uri: "content://drive/b" },
    );
    keep.load();
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }, { file: b, reason: "opened" }]);
    await until(() => keep.has(a) && keep.has(b));
    expect(asked.sort()).toEqual(["content://drive/b", "http://pc/a"]);
    expect(keep.uriOf(a)).toBe(`file:///kept/${fileKey(a)}.${MB}`);

    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => !keep.has(b));
    expect([...disk.keys()]).toEqual([`${fileKey(a)}.${MB}`]);
  });

  it("waits for a file nothing can give, and saves it once asked again", async () => {
    const a = file("a", 1);
    let reachable = false;
    const { engine: keep } = world(() => (reachable ? { kind: "url", uri: "http://pc/a", headers: {} } : null));
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.snapshot().unavailable === 1);
    reachable = true;
    keep.nudge();
    await until(() => keep.has(a));
  });

  it("keeps files already on disk when started before the library gives its wanted list", async () => {
    const a = file("a", 1);
    const name = `${fileKey(a)}.${MB}`;
    const { disk, asked, engine: keep } = world(() => null);
    disk.set(name, MB);
    keep.load();
    keep.start();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(disk.has(name)).toBe(true);
    expect(keep.has(a)).toBe(true);

    keep.setWanted([{ file: a, reason: "favorite" }]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(disk.has(name)).toBe(true);
    expect(asked).toEqual([]);
  });
});
