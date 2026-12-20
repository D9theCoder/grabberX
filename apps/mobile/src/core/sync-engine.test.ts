import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexFile, OfflinePlanEntry, OfflinePlanResponse } from "@grabberx/shared/lib/offline";
import { ApiError } from "./api";
import { copyFileName, fileKey } from "./offline-plan";
import { SyncEngine } from "./sync-engine";
import type { Folder, SyncPc, SyncStore } from "./sync-engine";

const session = { baseUrl: "http://pc:3211", token: "t" };
const BYTES = 100;

const entry = (n: number): OfflinePlanEntry => ({
  id: `a/${n}.jpg`,
  account: "a",
  path: `${n}.jpg`,
  v: "v1",
  kind: "image",
  bytes: BYTES,
  state: "ready",
});

const planOf = (entries: OfflinePlanEntry[], over: Partial<OfflinePlanResponse> = {}): OfflinePlanResponse => ({
  ok: true,
  enabled: true,
  epoch: "e",
  seq: 1,
  full: true,
  budgetBytes: 10_000,
  entries,
  removed: [],
  totals: { planned: entries.length, ready: entries.length, pending: 0, failed: 0, readyBytes: 0, pendingBytes: 0 },
  paused: null,
  etaSeconds: null,
  ffmpeg: true,
  imagePreset: "img",
  videoPreset: "vid",
  ...over,
});

/** A PC and a disk in memory. `answers` says what the copy route does for a file path. */
function world(entries: OfflinePlanEntry[], answers: Record<string, { status: number; arrives?: number; etag?: null }> = {}) {
  const disk: Record<Folder, Map<string, number>> = { copies: new Map(), thumbs: new Map() };
  const transfers: { url: string; from: number }[] = [];
  let plan = planOf(entries);
  let reachable = true;
  let free = 10 * 1024 ** 3;
  const answerFor = (url: string) =>
    url.includes("/offline/thumb") ? { status: 200 } : (answers[new URL(url).searchParams.get("path")!] ?? { status: 200 });
  const needPc = () => {
    if (!reachable) throw new ApiError("unreachable", "Can't reach your PC.");
  };
  const store: SyncStore = {
    list: (folder) => [...disk[folder].keys()],
    size: (folder, name) => disk[folder].get(name) ?? 0,
    async transfer(folder, name, url) {
      if (!reachable) throw new Error("no route");
      transfers.push({ url, from: disk[folder].get(name) ?? 0 });
      const answer = answerFor(url);
      if (answer.status >= 300) throw new Error(`HTTP ${answer.status}`);
      // A 202 is a success to the downloader: its short JSON body lands in the file.
      const size = answer.status === 202 ? 40 : (answer.arrives ?? BYTES);
      disk[folder].set(name, size);
      if (answer.arrives !== undefined) throw new Error("connection reset");
      return size;
    },
    rename(folder, name, to) {
      disk[folder].set(to, disk[folder].get(name)!);
      disk[folder].delete(name);
    },
    remove: (folder, name) => void disk[folder].delete(name),
    uri: (folder, name) => `file:///${folder}/${name}`,
    freeBytes: () => free,
  };
  const pc: SyncPc = {
    async plan() {
      needPc();
      return plan;
    },
    async probe(_session, url) {
      needPc();
      const { status, etag } = answerFor(url) as { status: number; etag?: null };
      return { status, bytes: BYTES, etag: etag === null ? null : `"${new URL(url).searchParams.get("v")}-img"` };
    },
  };
  const onRevoked = vi.fn();
  /** Files the phone keeps whole elsewhere, by id. */
  const keptWhole = new Set<string>();
  const engine = new SyncEngine({ session, store, pc, onRevoked, onPlanChanged: () => {}, heldInFull: (file) => keptWhole.has(file.id) });
  return {
    engine,
    keptWhole,
    store,
    disk,
    transfers,
    answers,
    onRevoked,
    setPlan: (next: OfflinePlanResponse) => (plan = next),
    setReachable: (value: boolean) => (reachable = value),
    setFree: (value: number) => (free = value),
  };
}

type World = ReturnType<typeof world>;

const settle = () => vi.advanceTimersByTimeAsync(1000);
const saved = (n: number) => copyFileName(fileKey(entry(n)), "img", BYTES);
const engines: SyncEngine[] = [];
/** Starts an engine, after `before` has set up the phone or the PC. */
function run(entries: OfflinePlanEntry[], answers?: Record<string, { status: number; arrives?: number }>, before?: (made: World) => void) {
  vi.useFakeTimers();
  const made = world(entries, answers);
  engines.push(made.engine);
  before?.(made);
  made.engine.load();
  made.engine.start();
  return made;
}

afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
  vi.useRealTimers();
});

describe("SyncEngine copies", () => {
  it("collects the plan by itself", async () => {
    const { engine, disk } = run([entry(2), entry(1)]);
    await settle();
    expect([...disk.copies.keys()].sort()).toEqual([saved(1), saved(2)].sort());
    expect(engine.snapshot().copies).toMatchObject({ done: 2, bytes: 2 * BYTES, planned: 2 });
    expect(engine.copyUri(entry(1))).toBe(`file:///copies/${saved(1)}`);
  });

  it("drops the answer of a 202, and asks again later", async () => {
    const { disk, transfers, answers } = run([entry(1)], { "1.jpg": { status: 202 } });
    await settle();
    expect(disk.copies.size).toBe(0);
    expect(transfers).toHaveLength(1);
    answers["1.jpg"] = { status: 200 };
    await vi.advanceTimersByTimeAsync(90_000);
    expect([...disk.copies.keys()]).toEqual([saved(1)]);
  });

  it.each([422, 501])("gives up on a copy the PC answers %i for, and keeps going", async (status) => {
    const { engine, disk, transfers } = run([entry(2), entry(1)], { "2.jpg": { status } });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect([...disk.copies.keys()]).toEqual([saved(1)]);
    expect(transfers.filter((t) => t.url.includes("2.jpg"))).toHaveLength(1);
    expect(engine.snapshot().copies.failed).toBe(1);
  });

  it("keeps a broken download and continues it", async () => {
    const { disk, transfers, answers } = run([entry(1)], { "1.jpg": { status: 200, arrives: 60 } });
    await settle();
    expect([...disk.copies]).toEqual([[`${fileKey(entry(1))}.img.part`, 60]]);
    delete answers["1.jpg"];
    await vi.advanceTimersByTimeAsync(40_000);
    expect(transfers.at(-1)!.from).toBe(60);
    expect([...disk.copies.keys()]).toEqual([saved(1)]);
  });

  it("stops and reports a removed phone", async () => {
    const { transfers, onRevoked } = run([entry(1)], { "1.jpg": { status: 401 } });
    await settle();
    expect(onRevoked).toHaveBeenCalledTimes(1);
    const before = transfers.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(transfers).toHaveLength(before);
  });

  it("lists the folders only when it loads", async () => {
    const { engine, store, disk, setPlan } = run([entry(1), entry(2)]);
    const listed = vi.spyOn(store, "list");
    await settle();
    setPlan(planOf([entry(1)], { seq: 2 }));
    engine.nudge();
    await settle();
    expect(listed).not.toHaveBeenCalled();
    expect([...disk.copies.keys()]).toEqual([saved(1)]);
  });

  it("applies a plan delta, removing what left it, and forgets what was deleted", async () => {
    const { engine, disk, setPlan } = run([entry(2), entry(1)]);
    await settle();
    setPlan(planOf([], { full: false, seq: 2, removed: [entry(2).id] }));
    await vi.advanceTimersByTimeAsync(61_000);
    expect([...disk.copies.keys()]).toEqual([saved(1)]);
    engine.forget([entry(1)]);
    expect(disk.copies.size).toBe(0);
    expect(engine.copyUri(entry(1))).toBeNull();
  });

  it.each<[string, (engine: SyncEngine, on: boolean) => void, object]>([
    ["paused", (engine, on) => engine.setPaused(on), { phase: "paused" }],
    ["Battery Saver is on", (engine, on) => engine.setBatterySaving(on), { phase: "waiting", waiting: "battery" }],
  ])("downloads nothing while %s, says so, and carries on after", async (_name, hold, shown) => {
    const { engine, disk, transfers } = run([entry(1)], {}, (made) => hold(made.engine, true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(transfers).toHaveLength(0);
    expect(engine.snapshot()).toMatchObject(shown);
    hold(engine, false);
    await settle();
    expect(disk.copies.size).toBe(1);
  });

  it("keeps an account's copies off the phone when asked, drops what it had, and lets them come again", async () => {
    const other = (n: number): OfflinePlanEntry => ({ ...entry(n), id: `b/${n}.jpg`, account: "b" });
    const { engine, disk } = run([entry(1), other(2)]);
    await settle();
    expect(disk.copies.size).toBe(2);
    expect(engine.copyBytes(other(2))).toBe(BYTES);
    engine.setLeftOut(new Set(["b"]));
    engine.dropCopies([other(2)]);
    await vi.advanceTimersByTimeAsync(61_000);
    expect([...disk.copies.keys()]).toEqual([saved(1)]);
    expect(engine.copyBytes(other(2))).toBeNull();
    // The left-out copy never comes, so the count reads finished.
    expect(engine.snapshot().copies).toMatchObject({ done: 1, planned: 1 });
    engine.setLeftOut(new Set());
    await settle();
    expect(disk.copies.size).toBe(2);
  });

  it("skips the copy of a file kept whole, drops the one it had, and fetches it again once it is let go", async () => {
    const { engine, disk, keptWhole } = run([entry(1), entry(2)], {}, (made) => made.keptWhole.add(entry(2).id));
    await settle();
    expect([...disk.copies.keys()]).toEqual([saved(1)]);
    expect(engine.snapshot().copies).toMatchObject({ done: 1, planned: 1 });
    keptWhole.add(entry(1).id);
    engine.heldInFullChanged(true);
    expect(disk.copies.size).toBe(0);
    keptWhole.clear();
    engine.heldInFullChanged(false);
    await settle();
    expect([...disk.copies.keys()].sort()).toEqual([saved(1), saved(2)].sort());
    expect(engine.snapshot().copies).toMatchObject({ done: 2, planned: 2 });
  });

  it("waits for the PC, then carries on without being asked", async () => {
    const { engine, disk, setReachable } = run([entry(1)], {}, (made) => made.setReachable(false));
    await settle();
    expect(engine.snapshot()).toMatchObject({ phase: "waiting", waiting: "pc" });
    setReachable(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(disk.copies.size).toBe(1);
  });

  it("says when the phone is full", async () => {
    const { engine, disk } = run([entry(1)], {}, (made) => made.setFree(1000));
    await settle();
    expect(engine.snapshot()).toMatchObject({ phase: "waiting", waiting: "storage" });
    expect(disk.copies.size).toBe(0);
  });

  it("shows what a restart left on the disk before the PC is asked, and doesn't fetch it again", async () => {
    const { engine, transfers } = run([entry(1)], {}, (made) => void made.disk.copies.set(saved(1), BYTES));
    expect(engine.copyUri(entry(1))).not.toBeNull();
    await settle();
    expect(transfers).toHaveLength(0);
  });

  it("loads from preloaded folder lists without listing the disk synchronously", () => {
    const made = world([entry(1)]);
    const listSpy = vi.spyOn(made.store, "list");
    const thumb = fileKey({ id: "a/1.jpg", v: "v1" });
    made.engine.load({ copies: [saved(1)], thumbs: [thumb] });
    expect(listSpy).not.toHaveBeenCalled();
    expect(made.engine.copyUri(entry(1))).not.toBeNull();
    expect(made.engine.thumbUri({ id: "a/1.jpg", v: "v1" })).toBe(`file:///thumbs/${thumb}`);
  });

  it("deletes nothing while offline sync is off on the PC", async () => {
    const { engine, disk, setPlan } = run([entry(1)]);
    await settle();
    setPlan(planOf([], { enabled: false }));
    engine.nudge();
    await settle();
    expect(disk.copies.size).toBe(1);
    expect(engine.snapshot().phase).toBe("disabled");
  });
});

describe("SyncEngine thumbnails", () => {
  const file = (n: number) => ({ id: `a/${n}.jpg`, account: "a", folder: "", filename: `${n}.jpg`, v: "v1" }) as OfflineIndexFile;

  it("saves one for each file and drops those of files that are gone", async () => {
    const { engine, disk } = run([]);
    engine.setFiles([file(1), file(2)]);
    await settle();
    expect(engine.thumbUri(file(1))).toBe(`file:///thumbs/${fileKey(file(1))}`);
    expect(engine.snapshot().thumbs).toEqual({ done: 2, total: 2 });
    engine.setFiles([file(2)]);
    await settle();
    expect([...disk.thumbs.keys()]).toEqual([fileKey(file(2))]);
  });
});

describe("stopping while the PC doesn't answer", () => {
  it("doesn't wait for the plan, so unpairing can delete what was saved at once", async () => {
    const onPlanChanged = vi.fn();
    const plan = vi.fn(() => new Promise<never>(() => {}));
    const engine = new SyncEngine({
      session,
      store: world([]).store,
      pc: { plan, probe: async () => ({ status: 200, bytes: 0 }) },
      onPlanChanged,
      onRevoked: () => {},
    });
    engine.start();
    await vi.waitFor(() => expect(plan).toHaveBeenCalled());

    await engine.stop();
    expect(onPlanChanged).not.toHaveBeenCalled();
  });
});
