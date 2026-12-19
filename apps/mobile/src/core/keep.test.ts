import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { DEFAULT_KEEP, keepAccount, keepPlan, noteOpened, parseKeep, pinFiles } from "./keep";
import type { KeepPrefs } from "./keep";
import { KeepEngine } from "./keep-engine";
import type { CopyProbe, KeepSource, KeepStore } from "./keep-engine";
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
    const pinned = pinFiles(prefs({ opened: { [video.id]: 1 } }), [video], true, 7);
    expect(pinned.pinned).toEqual({ [video.id]: 7 });
    expect(pinFiles(pinned, [video], false, 8)).toMatchObject({ pinned: {}, opened: {} });
    const kept = keepAccount(prefs({ accounts: { Alice: { media: "both", newest: null } } }), "alice", { media: "videos", newest: 10 });
    expect(kept.accounts).toEqual({ alice: { media: "videos", newest: 10 } });
    expect(keepAccount(kept, "ALICE", null).accounts).toEqual({});
  });

  it("keeps files and accounts in the quality picked for their kind, and originals otherwise", () => {
    const picked = { image: "compact", video: "original" } as const;
    const [photo, , video, other] = files;
    let kept = pinFiles(prefs({}), [photo!, video!], true, 1, picked);
    expect(kept.qualities).toEqual({ [photo!.id]: "compact" });
    kept = keepAccount(kept, "b", { media: "both", newest: null, quality: { image: "high", video: "compact" } });
    const plan = keepPlan(files, kept, () => false);
    expect(Object.fromEntries(plan.wanted.map((item) => [item.file.id, item.quality]))).toMatchObject({
      [photo!.id]: "compact",
      [video!.id]: undefined,
      [other!.id]: "high",
    });
    expect(parseKeep(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    // Kept again as the original, the smaller quality is forgotten, and so it is when let go.
    expect(pinFiles(kept, [photo!], true, 2).qualities).toEqual({});
    expect(pinFiles(kept, [photo!], false, 2).qualities).toEqual({});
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

  function world(source: (item: OfflineIndexFile, quality: string) => KeepSource, probe?: (uri: string) => Promise<CopyProbe>, sent = MB) {
    const disk = new Map<string, number>();
    const asked: string[] = [];
    const store: KeepStore = {
      list: () => [...disk.keys()],
      size: (name) => disk.get(name) ?? 0,
      async transfer(name, url) {
        asked.push(url);
        const size = url.includes("small") ? sent : MB;
        disk.set(name, size);
        return size;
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
    engine = new KeepEngine({ store, sourceOf: source, probe });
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

  const copies = (item: OfflineIndexFile, quality: string): KeepSource =>
    quality === "original" ? { kind: "url", uri: `http://pc/whole/${item.filename}`, headers: {} } : { kind: "copy", uri: "http://pc/small", headers: {} };

  it("swaps an original for a smaller copy once the PC has it, and doesn't call that copy the file itself", async () => {
    const a = file("a", 1);
    let state: CopyProbe["state"] = "preparing";
    const { disk, engine: keep } = world(copies, async () => ({ state, bytes: 1000 }), 1000);
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.wholeUriOf(a) !== null);

    keep.setWanted([{ file: a, reason: "pinned", quality: "compact" }]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(keep.bytesOf(a)).toBe(MB);
    state = "ready";
    keep.nudge();
    await until(() => keep.bytesOf(a) === 1000);
    expect([...disk.keys()]).toEqual([`${fileKey(a)}.1000.compact`]);
    expect(keep.wholeUriOf(a)).toBeNull();

    keep.load();
    expect(keep.bytesOf(a)).toBe(1000);
  });

  it("keeps the original when the PC can't make it smaller, and asks an old PC only once", async () => {
    const a = file("a", 1);
    const b = file("a", 2);
    const first = world(copies, async () => ({ state: "refused", bytes: 0 }));
    first.engine.start();
    first.engine.setWanted([{ file: a, reason: "pinned", quality: "high" }]);
    await until(() => first.engine.wholeUriOf(a) !== null);
    await first.engine.stop();

    let probes = 0;
    const { engine: keep } = world(copies, async () => {
      probes += 1;
      return { state: null, bytes: 0 };
    });
    keep.setWorkers(1);
    keep.start();
    keep.setWanted([a, b].map((item) => ({ file: item, reason: "pinned", quality: "high" })));
    await until(() => keep.snapshot().outdated && keep.snapshot().unavailable === 2);
    expect(probes).toBeLessThanOrEqual(2);
  });

  it("asks an old PC again by itself, and saves the copy once the PC has been updated", async () => {
    vi.useFakeTimers();
    try {
      const a = file("a", 1);
      let state: CopyProbe["state"] = null;
      const { engine: keep } = world(copies, async () => ({ state, bytes: 1000 }), 1000);
      keep.start();
      keep.setWanted([{ file: a, reason: "pinned", quality: "compact" }]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(keep.snapshot().outdated).toBe(true);
      state = "ready";
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      expect(keep.bytesOf(a)).toBe(1000);
    } finally {
      vi.useRealTimers();
    }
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
