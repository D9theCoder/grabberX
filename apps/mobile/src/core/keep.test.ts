import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { DEFAULT_KEEP, keepAccount, keepChoice, keepPlan, keptBy, noteOpened, openedAfterStop, parseKeep, PendingSplits, pinFiles, renamedFileId, renamedKeep, splitKeep } from "./keep";
import type { KeepPrefs } from "./keep";
import { KeepEngine, MISSING_GRACE_MS } from "./keep-engine";
import type { CopyProbe, KeepSource, KeepStore } from "./keep-engine";
import { fileKey } from "./file-key";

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

describe("openedAfterStop", () => {
  const files = [file("a", 1), file("a", 2), file("a", 3), file("b", 4)];

  it("spares only the opened files that fit their limit once favorites, accounts and pins are gone", () => {
    // a/1 is pinned and opened; b/4 a favorite and opened, opened longest ago, past the 2 MB limit.
    const opened = { "a/1_1.jpg": 3, "a/2_1.jpg": 2, "b/4_1.jpg": 1 };
    const kept = openedAfterStop(files, prefs({ opened, openedLimitMB: 2, pinned: { "a/1_1.jpg": 5 }, favorites: true }));
    expect([...kept].sort()).toEqual(["a/1_1.jpg", "a/2_1.jpg"]);
  });

  it("spares nothing when nothing was opened", () => {
    expect(openedAfterStop(files, prefs({ pinned: { "a/1_1.jpg": 5 } })).size).toBe(0);
  });
});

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
    expect(parseKeep({ autoOpened: "sideways", workers: 129, accounts: { a: { media: "both", newest: -1 }, b: { media: 1 } } })).toEqual({
      ...DEFAULT_KEEP,
      accounts: { a: { media: "both", newest: null } },
    });
  });
});

describe("keeping a file twice", () => {
  const starred = file("a", 1);
  const plain = file("a", 2);
  const isStar = (item: { id: string }) => item.id === starred.id;

  it("knows a favorite is kept already, only while favorites are kept", () => {
    expect(keptBy(prefs({ favorites: true }), starred, isStar)).toBe("favorite");
    expect(keptBy(prefs({ favorites: true }), plain, isStar)).toBeNull();
    expect(keptBy(prefs({ favorites: false }), starred, isStar)).toBeNull();
  });

  it("counts a whole account, but not its newest few, other kinds or a smaller quality", () => {
    const by = (rule: KeepPrefs["accounts"][string], item = plain) => keptBy(prefs({ accounts: { A: rule } }), item, () => false);
    expect(by({ media: "both", newest: null })).toBe("account");
    expect(by({ media: "both", newest: 50 })).toBeNull();
    expect(by({ media: "videos", newest: null })).toBeNull();
    expect(by({ media: "both", newest: null, quality: { image: "compact", video: "original" } })).toBeNull();
    expect(by({ media: "both", newest: null }, file("b", 1))).toBeNull();
  });

  it("keeps only the rest of a selection, and lets go only of what is kept by hand", () => {
    const pinned = { [plain.id]: 1 };
    const other = file("a", 3);
    expect(keepChoice([starred, plain, other], pinned, isStar)).toEqual({ toKeep: [other], byHand: [plain] });
    expect(keepChoice([starred], pinned, isStar)).toEqual({ toKeep: [], byHand: [] });
  });

  it("lets a favorite go with its star, as it was never kept by hand as well", () => {
    const starredNow = keepPlan([starred], prefs({ favorites: true }), isStar);
    expect(ids(starredNow)).toEqual([`${starred.id}:favorite`]);
    expect(keepPlan([starred], prefs({ favorites: true }), () => false).wanted).toEqual([]);
  });
});

describe("renamedKeep", () => {
  it("moves pins, their qualities, opened files and the account's rule to the new name", () => {
    const before: KeepPrefs = {
      ...DEFAULT_KEEP,
      pinned: { "Old/1.jpg": 1, "Other/2.jpg": 2, "Older/3.jpg": 3 },
      qualities: { "Old/1.jpg": "compact" },
      opened: { "Old/Video/4.mp4": 4 },
      accounts: { old: { media: "both", newest: 10 } },
    };
    const after = renamedKeep(before, "Old", "New");
    expect(after.pinned).toEqual({ "New/1.jpg": 1, "Other/2.jpg": 2, "Older/3.jpg": 3 });
    expect(after.qualities).toEqual({ "New/1.jpg": "compact" });
    expect(after.opened).toEqual({ "New/Video/4.mp4": 4 });
    expect(after.accounts).toEqual({ New: { media: "both", newest: 10 } });
  });

  it("is the same object when nothing of the album is kept", () => {
    const prefs = { ...DEFAULT_KEEP, pinned: { "Other/1.jpg": 1 } };
    expect(renamedKeep(prefs, "Old", "New")).toBe(prefs);
    expect(renamedFileId("Older/1.jpg", "Old", "New")).toBe("Older/1.jpg");
  });
});

describe("splitKeep", () => {
  it("moves what was kept of the files that went, and keeps every folder of an account kept whole", () => {
    const before: KeepPrefs = {
      ...DEFAULT_KEEP,
      pinned: { "ana/1.jpg": 1, "ana/2.jpg": 2 },
      qualities: { "ana/2.jpg": "compact" },
      opened: { "ana/3.jpg": 3 },
      accounts: { ana: { media: "both", newest: null } },
    };
    const moved = new Map([["ana/2.jpg", "ana_x/2.jpg"]]);
    const after = splitKeep(before, "ana", moved, ["ana_x"]);
    expect(after.pinned).toEqual({ "ana/1.jpg": 1, "ana_x/2.jpg": 2 });
    expect(after.qualities).toEqual({ "ana_x/2.jpg": "compact" });
    expect(after.opened).toBe(before.opened);
    expect(after.accounts).toEqual({ ana: { media: "both", newest: null }, ana_x: { media: "both", newest: null } });
    expect(splitKeep(DEFAULT_KEEP, "ana", moved, ["ana_x"])).toBe(DEFAULT_KEEP);
  });
});

describe("PendingSplits", () => {
  const split = { from: "ana", folders: ["ana_x"] };
  const whole = [file("ana", 1), file("ana_x", 2), file("ana_x", 3)];
  const moved = (found: ReturnType<PendingSplits["arrived"]>) => found.flatMap(({ moves }) => moves.map(({ oldId, file: item }) => `${oldId}>${item.id}`));

  it("moves what is kept with another read's list that lands in the middle of the split", () => {
    const splits = new PendingSplits();
    // Asked for by the app itself while the PC was still moving files, and in only once the phone heard it was done.
    const early = splits.asking();
    splits.add(split);
    expect(moved(splits.arrived([file("ana", 1), file("ana", 3), file("ana_x", 2)], early))).toEqual(["ana/2_1.jpg>ana_x/2_1.jpg"]);
    // It showed only a part, so the split isn't over.
    const own = splits.asking();
    expect(moved(splits.arrived(whole, own))).toEqual(["ana/2_1.jpg>ana_x/2_1.jpg", "ana/3_1.jpg>ana_x/3_1.jpg"]);
    expect(splits.arrived(whole, [])).toEqual([]);
  });

  it("waits for a list that shows the split, also when the read right after it failed", () => {
    const splits = new PendingSplits();
    splits.add(split);
    expect(splits.arrived([file("ana", 1), file("ana", 2)], [])).toEqual([]);
    splits.asking();
    expect(moved(splits.arrived(whole, splits.asking()))).toHaveLength(2);
  });

  it("doesn't take a file that stayed for one of the same name in the new folder", () => {
    const splits = new PendingSplits();
    splits.add(split);
    expect(moved(splits.arrived([file("ana", 1), file("ana_x", 1)], []))).toEqual([]);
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
      readNotes: () => notes.text,
      writeNotes: (text) => void (notes.text = text),
    };
    engine = new KeepEngine({ store, sourceOf: source, probe, now: () => Date.now() + clock.offset });
    return { disk, asked, engine, notes, store };
  }
  const notes: { text: string | null } = { text: null };
  const clock = { offset: 0 };
  beforeEach(() => {
    notes.text = null;
    clock.offset = 0;
  });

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

    // Let go of on purpose, so it goes at once.
    keep.setWanted([{ file: a, reason: "pinned" }], [fileKey(b)]);
    await until(() => !keep.has(b));
    expect([...disk.keys()]).toEqual([`${fileKey(a)}.${MB}`]);
  });

  /** Holds every transfer until it is let go, and counts how many are on their way. */
  function holding(store: KeepStore) {
    const waiting: (() => void)[] = [];
    const seen = { now: 0, most: 0 };
    const held = <T extends unknown[]>(run: (...args: T) => Promise<number>) => async (...args: T) => {
      seen.most = Math.max(seen.most, ++seen.now);
      await new Promise<void>((resolve) => waiting.push(resolve));
      seen.now -= 1;
      return run(...args);
    };
    store.transfer = held(store.transfer);
    store.copyFrom = held(store.copyFrom);
    return { seen, letGo: () => waiting.splice(0).forEach((resolve) => resolve()) };
  }
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ file: file("a", index + 1), reason: "account" as const }));

  it("saves as many at once as it is told to, up to 128", async () => {
    const { engine: keep, store } = world((item) => ({ kind: "url", uri: `http://pc/${item.filename}`, headers: {} }));
    const { seen, letGo } = holding(store);
    keep.setWorkers(500);
    keep.start();
    keep.setWanted(many(200));
    await until(() => seen.now === 128);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(seen.most).toBe(128);
    // Fewer from here on, though the round had more to go.
    keep.setWorkers(2);
    letGo();
    await until(() => seen.now === 2);
    await until(() => (letGo(), keep.snapshot().missing === 0));
    expect(seen.now).toBe(0);
  });

  it("only adds when told to, so nothing goes with the app closed", async () => {
    const [kept, old] = [file("a", 1), file("a", 2)];
    const { disk, store } = world(() => null);
    disk.set(`${fileKey(old)}.${MB}`, MB);
    disk.set(`${fileKey(file("a", 3))}.part`, 10);
    notes.text = JSON.stringify({ missingSince: { [fileKey(old)]: 1 } });
    engine = new KeepEngine({ store, sourceOf: () => ({ kind: "url", uri: "http://pc/a", headers: {} }), onlyAdds: true });
    engine.load();
    engine.start();
    engine.setWanted([{ file: kept, reason: "pinned" }]);
    await until(() => engine!.has(kept));
    expect(engine.has(old)).toBe(true);
    expect([...disk.keys()].sort()).toEqual([`${fileKey(kept)}.${MB}`, `${fileKey(old)}.${MB}`, `${fileKey(file("a", 3))}.part`].sort());
    expect(notes.text).toContain(fileKey(old));
  });

  it("counts a file that keeps failing as resting, so nothing waits for it", async () => {
    const { engine: keep, store } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    store.transfer = async () => {
      throw new Error("HTTP 404");
    };
    keep.start();
    keep.setWanted([{ file: file("a", 1), reason: "pinned" }]);
    await until(() => keep.snapshot().resting === 1);
    expect(keep.snapshot()).toMatchObject({ missing: 1, unavailable: 0, current: null });
  });

  it("asks Google Drive for a few at once however many the PC may send", async () => {
    const { engine: keep, store } = world((item) => ({ kind: "content", uri: `content://drive/${item.filename}` }));
    const { seen, letGo } = holding(store);
    keep.setWorkers(128);
    keep.start();
    keep.setWanted(many(30));
    await until(() => seen.now === 8);
    await until(() => (letGo(), keep.snapshot().missing === 0));
    expect(seen.most).toBe(8);
  });

  it("doesn't start more files at once than the phone has room for, and saves the rest after them", async () => {
    const { engine: keep, store } = world((item) => ({ kind: "url", uri: `http://pc/${item.filename}`, headers: {} }));
    const { seen, letGo } = holding(store);
    // Room for three beside the 200 MB always left.
    const free = { bytes: 203 * MB };
    store.freeBytes = () => free.bytes;
    keep.setWorkers(16);
    keep.start();
    keep.setWanted(many(5));
    await until(() => seen.now === 3);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(seen.most).toBe(3);
    free.bytes = 300 * MB;
    await until(() => (letGo(), keep.snapshot().missing === 0));
    expect(keep.snapshot().waiting).toBeNull();
  });

  it("clears everything kept, a file on its way included, and saves what is still wanted again", async () => {
    const a = file("a", 1);
    const b = file("a", 2);
    const { disk, engine: keep, store } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    const transfer = store.transfer;
    let finish = () => {};
    store.transfer = (name, url, headers, signal) =>
      name.startsWith(fileKey(b))
        ? new Promise((resolve, reject) => {
            disk.set(name, 10);
            // A real download ends on its signal too, but its last bytes can land first.
            finish = () => resolve(transfer(name, url, headers, signal));
            signal.addEventListener("abort", () => reject(new Error("aborted")));
          })
        : transfer(name, url, headers, signal);
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }, { file: b, reason: "pinned" }]);
    await until(() => keep.has(a) && disk.has(`${fileKey(b)}.part`));

    store.transfer = transfer;
    keep.clear();
    expect([...disk.keys()]).toEqual([]);
    finish();
    await until(() => keep.has(a) && keep.has(b));
    expect([...disk.keys()].sort()).toEqual([`${fileKey(a)}.${MB}`, `${fileKey(b)}.${MB}`].sort());
  });

  it("clears and stops keeping, so nothing is fetched again", async () => {
    const a = file("a", 1);
    const { disk, asked, engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.has(a));
    keep.clear(true);
    keep.nudge();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect([...disk.keys()]).toEqual([]);
    expect(asked).toHaveLength(1);

    // Chosen again later, it is saved as any other.
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.has(a));
  });

  it("counts the files held only because they were opened apart, as a cache", async () => {
    const a = file("a", 1);
    const b = file("a", 2);
    const c = file("a", 3);
    const { engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }, { file: b, reason: "opened" }, { file: c, reason: "opened" }]);
    await until(() => keep.has(a) && keep.has(b) && keep.has(c));
    await until(() => keep.snapshot().openedHeld === 2);
    expect(keep.snapshot()).toMatchObject({ held: 3, bytes: 3 * MB, openedHeld: 2, openedBytes: 2 * MB });
  });

  it("clears opened files at once and touches nothing kept on purpose", async () => {
    const pinned = file("a", 1);
    const favorite = file("a", 2);
    const account = file("b", 3);
    const opened = file("b", 4);
    const { disk, asked, engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    const wanted = [
      { file: pinned, reason: "pinned" as const },
      { file: favorite, reason: "favorite" as const },
      { file: account, reason: "account" as const },
      { file: opened, reason: "opened" as const },
    ];
    keep.setWanted(wanted);
    await until(() => wanted.every(({ file: item }) => keep.has(item)));

    keep.forget("opened");
    await until(() => !keep.has(opened));
    expect([...disk.keys()].sort()).toEqual([pinned, favorite, account].map((item) => `${fileKey(item)}.${MB}`).sort());
    await until(() => keep.snapshot().held === 3 && keep.snapshot().openedHeld === 0);
    expect(keep.snapshot()).toMatchObject({ bytes: 3 * MB, openedBytes: 0 });

    // The choices catch up a moment later without the opened file, and nothing is fetched again.
    keep.setWanted(wanted.slice(0, 3));
    keep.nudge();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(asked).toHaveLength(4);
    expect(keep.has(opened)).toBe(false);
  });

  it("clears kept files without the opened ones, and stopping leaves those wanted", async () => {
    const pinned = file("a", 1);
    const opened = file("a", 2);
    const { disk, asked, engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([{ file: pinned, reason: "pinned" }, { file: opened, reason: "opened" }]);
    await until(() => keep.has(pinned) && keep.has(opened));

    keep.clear(false, "opened");
    expect([...disk.keys()]).toEqual([`${fileKey(opened)}.${MB}`]);
    await until(() => keep.has(pinned));
    expect(asked).toHaveLength(3);

    keep.clear(true, "opened");
    keep.nudge();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect([...disk.keys()]).toEqual([`${fileKey(opened)}.${MB}`]);
    expect(keep.has(opened)).toBe(true);
    expect(asked).toHaveLength(3);
  });

  it("on clear and stop, keeps a favorite that was opened too, so it isn't fetched again", async () => {
    const starred = file("a", 1);
    const other = file("a", 2);
    const { disk, asked, engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([{ file: starred, reason: "favorite" }, { file: other, reason: "favorite" }]);
    await until(() => keep.has(starred) && keep.has(other));

    keep.clear(true, "opened", (item) => item.id === starred.id);
    expect([...disk.keys()]).toEqual([`${fileKey(starred)}.${MB}`]);
    // The choices catch up: it is wanted now because it was opened.
    keep.setWanted([{ file: starred, reason: "opened" }]);
    keep.nudge();
    await until(() => keep.snapshot().openedHeld === 1);
    expect(asked).toHaveLength(2);
    expect(keep.has(other)).toBe(false);
  });

  it("counts and clears an opened file waiting after it left the list with the opened files, across restarts", async () => {
    const pinned = file("a", 1);
    const opened = file("a", 2);
    const pc = (item: OfflineIndexFile): KeepSource => ({ kind: "url", uri: `http://pc/${item.filename}`, headers: {} });
    const { disk, engine: keep, store } = world(pc);
    keep.start();
    keep.setWanted([{ file: pinned, reason: "pinned" }, { file: opened, reason: "opened" }]);
    await until(() => keep.has(pinned) && keep.has(opened));

    // A list without the opened file: it waits, and still counts as opened.
    keep.setWanted([{ file: pinned, reason: "pinned" }]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(keep.has(opened)).toBe(true);
    await until(() => keep.snapshot().openedHeld === 1 && keep.snapshot().held === 2);

    // Clearing kept files leaves it.
    keep.clear(false, "opened");
    expect([...disk.keys()]).toEqual([`${fileKey(opened)}.${MB}`]);
    await until(() => keep.has(pinned));
    await keep.stop();

    const again = new KeepEngine({ store, sourceOf: pc, now: () => Date.now() + clock.offset });
    engine = again;
    again.load();
    expect(again.snapshot()).toMatchObject({ held: 2, openedHeld: 1, openedBytes: MB });
    again.start();
    again.setWanted([{ file: pinned, reason: "pinned" }]);

    // Clearing opened files takes it at once, without waiting out its time.
    again.forget("opened");
    await until(() => !again.has(opened));
    expect([...disk.keys()]).toEqual([`${fileKey(pinned)}.${MB}`]);
  });

  const copies = (item: OfflineIndexFile, quality: string): KeepSource =>
    quality === "original" ? { kind: "url", uri: `http://pc/whole/${item.filename}`, headers: {} } : { kind: "copy", uri: "http://pc/small", headers: {} };

  it("swaps an original for a smaller copy once the PC has it, and doesn't call that copy the file itself", async () => {
    const a = file("a", 1);
    let state: CopyProbe["state"] = "preparing";
    const { disk, engine: keep } = world(copies, async () => ({ state, bytes: 1000, status: 202 }), 1000);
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

  it("keeps the original when the PC can't make it smaller, and asks an old PC only a few times", async () => {
    const a = file("a", 1);
    const b = file("a", 2);
    const c = file("a", 3);
    const first = world(copies, async () => ({ state: "refused", bytes: 0, status: 422 }));
    first.engine.start();
    first.engine.setWanted([{ file: a, reason: "pinned", quality: "high" }]);
    await until(() => first.engine.wholeUriOf(a) !== null);
    await first.engine.stop();

    let probes = 0;
    const { engine: keep } = world(copies, async () => {
      probes += 1;
      return { state: null, bytes: 0, status: 404 };
    });
    keep.setWorkers(1);
    keep.start();
    keep.setWanted([a, b, c].map((item) => ({ file: item, reason: "pinned", quality: "high" })));
    await until(() => keep.snapshot().outdated && keep.snapshot().unavailable === 3);
    expect(probes).toBeLessThanOrEqual(3);
  });

  it("asks an old PC again by itself, and saves the copy once the PC has been updated", async () => {
    vi.useFakeTimers();
    try {
      const a = file("a", 1);
      let state: CopyProbe["state"] = null;
      const b = file("a", 2);
      const c = file("a", 3);
      const { engine: keep } = world(copies, async () => ({ state, bytes: 1000, status: state ? 200 : 404 }), 1000);
      keep.setWorkers(1);
      keep.start();
      keep.setWanted([a, b, c].map((item) => ({ file: item, reason: "pinned" as const, quality: "compact" as const })));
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

  it("keeps a file missing from the list for a while, even across restarts, then lets it go", async () => {
    const a = file("a", 1);
    const b = file("a", 2);
    const pc = (item: OfflineIndexFile): KeepSource => ({ kind: "url", uri: `http://pc/${item.filename}`, headers: {} });
    const { disk, engine: keep, store } = world(pc);
    keep.start();
    keep.setWanted([a, b].map((item) => ({ file: item, reason: "pinned" as const })));
    await until(() => keep.has(a) && keep.has(b));

    // A list without b: its account's drive isn't mounted on the PC, say.
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(keep.has(b)).toBe(true);
    expect(notes.text).toContain(fileKey(b));
    await keep.stop();

    clock.offset += MISSING_GRACE_MS - 60_000;
    const again = new KeepEngine({ store, sourceOf: pc, now: () => Date.now() + clock.offset });
    again.load();
    again.start();
    again.setWanted([{ file: a, reason: "pinned" }]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(again.has(b)).toBe(true);

    clock.offset += 2 * 60_000;
    again.nudge();
    await until(() => !again.has(b));
    expect([...disk.keys()]).toEqual([`${fileKey(a)}.${MB}`]);
    expect(notes.text).toBeNull();
    await again.stop();
  });

  it("forgets that a file went missing once it is back in the list", async () => {
    const a = file("a", 1);
    const pc = (item: OfflineIndexFile): KeepSource => ({ kind: "url", uri: `http://pc/${item.filename}`, headers: {} });
    const { engine: keep } = world(pc);
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.has(a));
    keep.setWanted([]);
    await until(() => notes.text !== null);
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => notes.text === null);
    expect(keep.has(a)).toBe(true);
  });

  it("deletes at once what was deleted here", async () => {
    const a = file("a", 1);
    const { engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.has(a));
    keep.release([a]);
    keep.setWanted([]);
    await until(() => !keep.has(a));
  });

  it("moves kept files to their album's new name without fetching them again", async () => {
    const a = file("a", 1);
    const moved = { ...a, id: "b/1.jpg", account: "b" };
    const { disk, asked, engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.has(a));
    keep.rekey([[fileKey(a), fileKey(moved)]]);
    expect(keep.has(moved)).toBe(true);
    expect([...disk.keys()]).toEqual([`${fileKey(moved)}.${MB}`]);
    keep.setWanted([{ file: moved, reason: "pinned" }]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(asked).toEqual(["http://pc/a"]);
  });

  it("of two copies left by a quality change, keeps the one in the quality wanted", async () => {
    const a = file("a", 1);
    const original = `${fileKey(a)}.${MB}`;
    const small = `${fileKey(a)}.1000.compact`;
    const { disk, asked, engine: keep } = world(copies, async () => ({ state: "ready", bytes: 1000, status: 200 }), 1000);
    // Listed in this order, the original would come first.
    disk.set(original, MB);
    disk.set(small, 1000);
    keep.load();
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned", quality: "compact" }]);
    await until(() => !disk.has(original));
    expect([...disk.keys()]).toEqual([small]);
    expect(asked).toEqual([]);
  });

  it("asks less and less often about a copy the PC is still making", async () => {
    vi.useFakeTimers();
    try {
      const a = file("a", 1);
      let probes = 0;
      const { engine: keep } = world(copies, async () => {
        probes += 1;
        return { state: "preparing", bytes: 0, status: 202 };
      });
      keep.start();
      keep.setWanted([{ file: a, reason: "pinned", quality: "compact" }]);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      // Every 4 s for ten minutes would be 150.
      expect(probes).toBeLessThan(20);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't take a moved file or an error for an old PC", async () => {
    const a = file("a", 1);
    const { engine: keep } = world(copies, async () => ({ state: null, bytes: 0, status: 500 }));
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned", quality: "compact" }]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(keep.snapshot().outdated).toBe(false);
  });

  it("asks again for a quality the PC refused once a while has passed", async () => {
    const a = file("a", 1);
    let state: CopyProbe["state"] = "refused";
    const { engine: keep } = world(copies, async () => ({ state, bytes: 1000, status: state === "ready" ? 200 : 422 }), 1000);
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned", quality: "compact" }]);
    await until(() => keep.wholeUriOf(a) !== null);
    state = "ready";
    clock.offset += 31 * 60_000;
    keep.nudge();
    await until(() => keep.bytesOf(a) === 1000);
  });

  it("lets a file go at once when that was said while the engine was busy elsewhere or held", async () => {
    const a = file("a", 1);
    const { engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.has(a));
    // Deleted here, but a round passes before the list without it arrives.
    keep.release([a]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(keep.has(a)).toBe(true);
    keep.setWanted([]);
    await until(() => !keep.has(a));
  });

  it("doesn't let a file go at once for a release from before it was wanted again", async () => {
    const a = file("a", 1);
    const { engine: keep } = world(() => ({ kind: "url", uri: "http://pc/a", headers: {} }));
    keep.start();
    keep.setWanted([], [fileKey(a)]);
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.has(a));
    // Only missing from this list, so it has its time.
    keep.setWanted([]);
    await until(() => notes.text !== null);
    expect(keep.has(a)).toBe(true);
  });

  it("waits as long as the PC asks, and lets the other files go on meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const stuck = Array.from({ length: 4 }, (_, n) => file("a", n + 1));
      const last = file("a", 9);
      const source = (item: OfflineIndexFile): KeepSource => ({ kind: "copy", uri: item === last ? "http://pc/small" : "http://pc/stuck", headers: {} });
      let asked = 0;
      const probe = async (uri: string): Promise<CopyProbe> => {
        if (uri.endsWith("small")) return { state: "ready", bytes: 1000, status: 200 };
        asked += 1;
        return { state: "preparing", bytes: 0, status: 202, retryAfterMs: 30 * 60_000 };
      };
      const { engine: keep } = world(source, probe, 1000);
      // One worker gives four places, all of which the stuck ones take first.
      keep.setWorkers(1);
      keep.start();
      keep.setWanted([...stuck, last].map((item) => ({ file: item, reason: "pinned" as const, quality: "compact" as const })));
      await vi.advanceTimersByTimeAsync(1000);
      expect(keep.bytesOf(last)).toBe(1000);
      await vi.advanceTimersByTimeAsync(25 * 60_000);
      expect(asked).toBe(stuck.length);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(asked).toBe(2 * stuck.length);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never takes files the PC says it doesn't have for an old PC", async () => {
    const files = Array.from({ length: 5 }, (_, n) => file("a", n + 1));
    let probes = 0;
    const { engine: keep } = world(copies, async () => {
      probes += 1;
      return { state: "missing", bytes: 0, status: 404 };
    });
    keep.start();
    keep.setWanted(files.map((item) => ({ file: item, reason: "pinned", quality: "compact" })));
    await until(() => probes === files.length);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(keep.snapshot().outdated).toBe(false);
  });

  it("drops a copy from Drive that ends after the engine stopped", async () => {
    const a = file("a", 1);
    let finish: (size: number) => void = () => {};
    const { disk, engine: keep, store } = world(() => ({ kind: "content", uri: "content://drive/a" }));
    store.copyFrom = (_uri, name) =>
      new Promise((resolve) => {
        finish = (size) => {
          disk.set(name, size);
          resolve(size);
        };
      });
    keep.start();
    keep.setWanted([{ file: a, reason: "pinned" }]);
    await until(() => keep.snapshot().current !== null);
    const stopping = keep.stop();
    await stopping;
    finish(MB);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(keep.has(a)).toBe(false);
    expect([...disk.keys()].some((name) => !name.endsWith(".part"))).toBe(false);
  });

  it("loads from preloaded folder names and notes without hitting the disk synchronously", () => {
    const a = file("a", 1);
    const { engine: keep, store } = world(() => null);
    const listSpy = vi.spyOn(store, "list");
    const notesSpy = vi.spyOn(store, "readNotes");
    keep.load({ names: [`${fileKey(a)}.${MB}`], notes: JSON.stringify({ missingSince: { [fileKey(a)]: 123 } }) });
    expect(listSpy).not.toHaveBeenCalled();
    expect(notesSpy).not.toHaveBeenCalled();
    expect(keep.has(a)).toBe(true);
    expect(keep.bytesOf(a)).toBe(MB);
  });
});
