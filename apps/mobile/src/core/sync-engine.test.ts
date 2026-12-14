import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexFile, OfflinePlanEntry, OfflinePlanResponse } from "@grabberx/shared/lib/offline";
import { ApiError } from "./api";
import { copyFileName, fileKey } from "./offline-plan";
import { SyncEngine } from "./sync-engine";
import type { Folder, SyncPc, SyncStore } from "./sync-engine";

const session = { baseUrl: "http://pc:3211", token: "t" };
const BYTES = 100;

const entry = (n: number, over: Partial<OfflinePlanEntry> = {}): OfflinePlanEntry => ({
  id: `a/${n}.jpg`,
  account: "a",
  path: `${n}.jpg`,
  v: "v1",
  kind: "image",
  bytes: BYTES,
  state: "ready",
  ...over,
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
function world(entries: OfflinePlanEntry[], answers: Record<string, { status: number; arrives?: number }> = {}) {
  const disk: Record<Folder, Map<string, number>> = { copies: new Map(), thumbs: new Map() };
  const transfers: { url: string; from: number }[] = [];
  let plan = planOf(entries);
  let reachable = true;
  let free = 10 * 1024 ** 3;
  const answerFor = (url: string) => {
    const path = new URL(url).searchParams.get("path")!;
    return url.includes("/offline/thumb") ? { status: 200 } : (answers[path] ?? { status: 200 });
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
      if (!reachable) throw new ApiError("unreachable", "Can't reach your PC.");
      return plan;
    },
    async probe(_session, url) {
      if (!reachable) throw new ApiError("unreachable", "Can't reach your PC.");
      return { status: answerFor(url).status, bytes: BYTES };
    },
  };
  const onRevoked = vi.fn();
  const engine = new SyncEngine({ session, store, pc, onRevoked, onPlanChanged: () => {} });
  return {
    engine,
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

const settle = () => vi.advanceTimersByTimeAsync(1000);
const saved = (n: number) => copyFileName(fileKey(entry(n)), "img", BYTES);
const engines: SyncEngine[] = [];
function run(...args: Parameters<typeof world>) {
  vi.useFakeTimers();
  const made = world(...args);
  engines.push(made.engine);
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
    const world = run([entry(1)], { "1.jpg": { status: 202 } });
    await settle();
    expect(world.disk.copies.size).toBe(0);
    expect(world.transfers).toHaveLength(1);
    world.answers["1.jpg"] = { status: 200 };
    await vi.advanceTimersByTimeAsync(90_000);
    expect([...world.disk.copies.keys()]).toEqual([saved(1)]);
  });

  it.each([422, 501])("gives up on a copy the PC answers %i for, and keeps going", async (status) => {
    const world = run([entry(2), entry(1)], { "2.jpg": { status } });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect([...world.disk.copies.keys()]).toEqual([saved(1)]);
    expect(world.transfers.filter((t) => t.url.includes("2.jpg"))).toHaveLength(1);
    expect(world.engine.snapshot().copies.failed).toBe(1);
  });

  it("keeps a broken download and continues it", async () => {
    const world = run([entry(1)], { "1.jpg": { status: 200, arrives: 60 } });
    await settle();
    expect([...world.disk.copies]).toEqual([[`${fileKey(entry(1))}.img.part`, 60]]);
    delete world.answers["1.jpg"];
    await vi.advanceTimersByTimeAsync(40_000);
    expect(world.transfers.at(-1)!.from).toBe(60);
    expect([...world.disk.copies.keys()]).toEqual([saved(1)]);
  });

  it("stops and reports a removed phone", async () => {
    const world = run([entry(1)], { "1.jpg": { status: 401 } });
    await settle();
    expect(world.onRevoked).toHaveBeenCalledTimes(1);
    const before = world.transfers.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(world.transfers).toHaveLength(before);
  });

  it("lists the folders only when it loads", async () => {
    const world = run([entry(1), entry(2)]);
    const listed = vi.spyOn(world.store, "list");
    await settle();
    world.setPlan(planOf([entry(1)], { seq: 2 }));
    world.engine.nudge();
    await settle();
    expect(listed).not.toHaveBeenCalled();
    expect([...world.disk.copies.keys()]).toEqual([saved(1)]);
  });

  it("removes what leaves the plan and what was deleted", async () => {
    const world = run([entry(2), entry(1)]);
    await settle();
    world.setPlan(planOf([], { full: false, seq: 2, removed: [entry(2).id] }));
    await vi.advanceTimersByTimeAsync(61_000);
    expect([...world.disk.copies.keys()]).toEqual([saved(1)]);
    world.engine.forget([entry(1)]);
    expect(world.disk.copies.size).toBe(0);
    expect(world.engine.copyUri(entry(1))).toBeNull();
  });

  it("downloads nothing while paused, and carries on when resumed", async () => {
    vi.useFakeTimers();
    const made = world([entry(1)]);
    engines.push(made.engine);
    made.engine.setPaused(true);
    made.engine.load();
    made.engine.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made.transfers).toHaveLength(0);
    expect(made.engine.snapshot().phase).toBe("paused");
    made.engine.setPaused(false);
    await settle();
    expect(made.disk.copies.size).toBe(1);
  });

  it("waits out Battery Saver, saying so", async () => {
    vi.useFakeTimers();
    const made = world([entry(1)]);
    engines.push(made.engine);
    made.engine.setBatterySaving(true);
    made.engine.load();
    made.engine.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made.transfers).toHaveLength(0);
    expect(made.engine.snapshot()).toMatchObject({ phase: "waiting", waiting: "battery" });
    made.engine.setBatterySaving(false);
    await settle();
    expect(made.disk.copies.size).toBe(1);
  });

  it("waits for the PC, then carries on without being asked", async () => {
    vi.useFakeTimers();
    const made = world([entry(1)]);
    engines.push(made.engine);
    made.setReachable(false);
    made.engine.start();
    await settle();
    expect(made.engine.snapshot()).toMatchObject({ phase: "waiting", waiting: "pc" });
    made.setReachable(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made.disk.copies.size).toBe(1);
  });

  it("says when the phone is full", async () => {
    vi.useFakeTimers();
    const made = world([entry(1)]);
    engines.push(made.engine);
    made.setFree(1000);
    made.engine.start();
    await settle();
    expect(made.engine.snapshot()).toMatchObject({ phase: "waiting", waiting: "storage" });
    expect(made.disk.copies.size).toBe(0);
  });

  it("shows what a restart left on the disk before the PC is asked, and doesn't fetch it again", async () => {
    vi.useFakeTimers();
    const made = world([entry(1)]);
    engines.push(made.engine);
    made.disk.copies.set(saved(1), BYTES);
    made.engine.load();
    expect(made.engine.copyUri(entry(1))).not.toBeNull();
    made.engine.start();
    await settle();
    expect(made.transfers).toHaveLength(0);
  });

  it("deletes nothing while offline sync is off on the PC", async () => {
    const world = run([entry(1)]);
    await settle();
    world.setPlan(planOf([], { enabled: false }));
    world.engine.nudge();
    await settle();
    expect(world.disk.copies.size).toBe(1);
    expect(world.engine.snapshot().phase).toBe("disabled");
  });
});

describe("SyncEngine thumbnails", () => {
  const file = (n: number) => ({ id: `a/${n}.jpg`, account: "a", folder: "", filename: `${n}.jpg`, v: "v1" }) as OfflineIndexFile;

  it("saves one for each file and drops those of files that are gone", async () => {
    const world = run([]);
    world.engine.setFiles([file(1), file(2)]);
    await settle();
    expect(world.engine.thumbUri(file(1))).toBe(`file:///thumbs/${fileKey(file(1))}`);
    expect(world.engine.snapshot().thumbs).toEqual({ done: 2, total: 2 });
    world.engine.setFiles([file(2)]);
    await settle();
    expect([...world.disk.thumbs.keys()]).toEqual([fileKey(file(2))]);
  });
});
