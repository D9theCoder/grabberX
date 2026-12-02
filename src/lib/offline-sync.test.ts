import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_FILES_CACHE, OFFLINE_LEGACY_FILES_CACHES, OFFLINE_THUMBS_CACHE } from "@/lib/offline";
import type { OfflineIndexFile, OfflinePause, OfflinePlanEntry, OfflinePlanResponse, OfflineIndexResponse } from "@/lib/offline";
import { reconcileOfflineFiles } from "@/lib/offline-db";
import type { OfflineCopyRecord, OfflineSyncMeta } from "@/lib/offline-db";
import {
  BACKGROUND_STALL_MS,
  COPY_MAX_ATTEMPTS,
  OfflineSyncEngine,
  REFRESH_EVERY,
} from "@/lib/offline-sync";
import type { OfflineStore, OfflineSyncSnapshot, SyncEnv } from "@/lib/offline-sync";

const ORIGIN = "https://phone.test";
const MINUTE = 60_000;

const collator = new Intl.Collator(undefined, { numeric: true });
const absolute = (key: string | { url: string }) => new URL(typeof key === "string" ? key : key.url, ORIGIN).href;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, what = "the condition", timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await sleep(4);
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("aborted", "AbortError"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

const copyUrlOf = (entry: Pick<OfflinePlanEntry, "account" | "path" | "v">) =>
  `/m/api/offline/file?${new URLSearchParams({ account: entry.account, path: entry.path, v: entry.v }).toString()}`;
const thumbUrlOf = (file: Pick<OfflineIndexFile, "account" | "folder" | "filename" | "v">) =>
  `/m/api/offline/thumb?${new URLSearchParams({ account: file.account, path: file.folder ? `${file.folder}/${file.filename}` : file.filename, v: file.v }).toString()}`;

interface AddOptions {
  kind?: "image" | "video";
  state?: "ready" | "pending" | "failed";
  bytes?: number;
}

function createPc() {
  const pc = {
    enabled: true,
    revoked: false,
    down: false,
    indexVersion: "v1",
    epoch: "e1",
    seq: 1,
    files: [] as OfflineIndexFile[],
    entries: new Map<string, OfflinePlanEntry>(),
    changedAt: new Map<string, number>(),
    removedAt: [] as { id: string; seq: number }[],
    paused: null as OfflinePause | null,
    ffmpeg: true,
    budgetBytes: 10_000_000,
    imagePreset: "img-v2-high",
    videoPreset: "vid-v2-high",
    fileStatus: new Map<string, number>(),
    thumbStatus: new Map<string, number>(),
    holdFiles: null as Promise<void> | null,
    onFile: null as ((path: string) => void) | null,
    log: { index: [] as string[], plan: [] as string[], thumbs: [] as string[], files: [] as string[] },

    add(i: number, options: AddOptions = {}): OfflinePlanEntry {
      const kind = options.kind ?? "image";
      const folder = kind === "image" ? "Image" : "Video";
      const filename = `${1000 + i}_1.${kind === "image" ? "jpg" : "mp4"}`;
      const id = `a/${folder}/${filename}`;
      pc.files.push({ id, account: "a", folder, filename, kind, size: 1000, mtime: 1, v: "64-1" });
      const entry: OfflinePlanEntry = { id, account: "a", path: `${folder}/${filename}`, v: "64-1", kind, bytes: options.bytes ?? 100, state: options.state ?? "ready" };
      pc.entries.set(id, entry);
      pc.seq += 1;
      pc.changedAt.set(id, pc.seq);
      return entry;
    },
    entry(i: number, kind: "image" | "video" = "image"): OfflinePlanEntry {
      const folder = kind === "image" ? "Image" : "Video";
      return pc.entries.get(`a/${folder}/${1000 + i}_1.${kind === "image" ? "jpg" : "mp4"}`)!;
    },
    setState(indexes: number[], state: "ready" | "pending" | "failed") {
      pc.seq += 1;
      for (const i of indexes) {
        const entry = pc.entry(i);
        pc.entries.set(entry.id, { ...entry, state });
        pc.changedAt.set(entry.id, pc.seq);
      }
    },
    touchAll() {
      pc.seq += 1;
      for (const id of pc.entries.keys()) pc.changedAt.set(id, pc.seq);
    },
    remove(i: number) {
      const entry = pc.entry(i);
      pc.entries.delete(entry.id);
      pc.files = pc.files.filter((file) => file.id !== entry.id);
      pc.seq += 1;
      pc.removedAt.push({ id: entry.id, seq: pc.seq });
    },

    totals() {
      const all = [...pc.entries.values()];
      const of = (state: string) => all.filter((entry) => entry.state === state);
      return {
        planned: all.length,
        ready: of("ready").length,
        pending: of("pending").length,
        failed: of("failed").length,
        readyBytes: of("ready").reduce((sum, entry) => sum + entry.bytes, 0),
        pendingBytes: of("pending").reduce((sum, entry) => sum + entry.bytes, 0),
      };
    },

    fetch: async (input: string, init?: RequestInit): Promise<Response> => {
      const url = new URL(input, ORIGIN);
      const signal = init?.signal;
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      if (pc.down) throw new TypeError("Failed to fetch");
      if (pc.revoked) return new Response(null, { status: 401 });

      if (url.pathname === "/m/api/offline/index") {
        pc.log.index.push(url.search);
        if (!pc.enabled) {
          return Response.json({ ok: true, enabled: false, version: "disabled", generatedAt: "", incremental: false, accounts: [], files: [], totalFiles: 0 } satisfies OfflineIndexResponse);
        }
        if (url.searchParams.get("since") === pc.indexVersion) return new Response(null, { status: 304 });
        return Response.json({
          ok: true,
          enabled: true,
          version: pc.indexVersion,
          generatedAt: "",
          incremental: false,
          accounts: [],
          files: pc.files,
          totalFiles: pc.files.length,
        } satisfies OfflineIndexResponse);
      }

      if (url.pathname === "/m/api/offline/plan") {
        pc.log.plan.push(url.search);
        const since = url.searchParams.get("since");
        const full = since === null || url.searchParams.get("epoch") !== pc.epoch;
        const all = [...pc.entries.values()].sort((a, b) => collator.compare(b.path.split("/").pop()!, a.path.split("/").pop()!));
        const body: OfflinePlanResponse = {
          ok: true,
          enabled: pc.enabled,
          epoch: pc.epoch,
          seq: pc.seq,
          full,
          budgetBytes: pc.budgetBytes,
          entries: full ? all : all.filter((entry) => (pc.changedAt.get(entry.id) ?? 0) > Number(since)),
          removed: full ? [] : pc.removedAt.filter((gone) => gone.seq > Number(since)).map((gone) => gone.id),
          totals: pc.totals(),
          paused: pc.paused,
          etaSeconds: null,
          ffmpeg: pc.ffmpeg,
          imagePreset: pc.imagePreset,
          videoPreset: pc.videoPreset,
        };
        return Response.json(body);
      }

      const path = url.searchParams.get("path") ?? "";
      if (url.pathname === "/m/api/offline/thumb") {
        pc.log.thumbs.push(path);
        const status = pc.thumbStatus.get(path);
        return status ? new Response(null, { status }) : new Response("thumb");
      }

      pc.log.files.push(path);
      await abortable(pc.holdFiles ?? Promise.resolve(), signal);
      pc.onFile?.(path);
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      const status = pc.fileStatus.get(path);
      if (status === 202) return new Response(null, { status, headers: { "retry-after": "1" } });
      if (status) return new Response(null, { status });
      const entry = [...pc.entries.values()].find((candidate) => candidate.path === path);
      return new Response("x", { headers: { "content-length": String(entry?.bytes ?? 100) } });
    },
  };
  return pc;
}

type FakePc = ReturnType<typeof createPc>;

function createCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const failures = { files: null as string | null };
  const caches = {
    stores,
    failures,
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        keys: async () => [...store.keys()].map((url) => ({ url })),
        match: async (key: string) => store.get(absolute(key))?.clone(),
        put: async (key: string, response: Response) => {
          if (name === OFFLINE_FILES_CACHE && failures.files) throw new DOMException("The quota has been exceeded.", failures.files);
          const body = await response.arrayBuffer();
          store.set(absolute(key), new Response(body));
        },
        delete: async (key: string) => store.delete(absolute(key)),
      };
    },
    delete: async (name: string) => stores.delete(name),
    store(name: string): Map<string, Response> {
      const found = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, found);
      return found;
    },
    storeCopy(entry: OfflinePlanEntry) {
      caches.store(OFFLINE_FILES_CACHE).set(absolute(copyUrlOf(entry)), new Response("x"));
    },
  };
  return caches;
}

function createDb() {
  const state = { meta: null as OfflineSyncMeta | null, files: [] as OfflineIndexFile[], copies: new Map<string, OfflineCopyRecord>() };
  const store: OfflineStore = {
    getMeta: async () => state.meta,
    setMeta: async (meta) => void (state.meta = meta),
    patchMeta: async (patch) => (state.meta ? (state.meta = { ...state.meta, ...patch }) : null),
    applySyncResponse: async (response, at, thumbCount) => {
      state.files = reconcileOfflineFiles(state.files, response);
      state.meta = {
        key: "sync",
        indexVersion: response.version,
        lastSyncedAt: at,
        totalFiles: response.totalFiles,
        thumbCount: thumbCount ?? state.meta?.thumbCount ?? 0,
        enabled: response.enabled,
        ...(state.meta?.imagePreset ? { imagePreset: state.meta.imagePreset } : {}),
        ...(state.meta?.videoPreset ? { videoPreset: state.meta.videoPreset } : {}),
      };
      return state.meta;
    },
    listFiles: async () => [...state.files],
    listCopies: async () => [...state.copies.values()],
    putCopies: async (records) => void records.forEach((record) => state.copies.set(record.id, record)),
    deleteCopies: async (ids) => void ids.forEach((id) => state.copies.delete(id)),
  };
  return Object.assign(state, { store });
}

function createBackground() {
  const port = {
    isSupported: false,
    isActive: false,
    queues: [] as { url: string; bytes: number }[][],
    stopped: 0,
    downloadedBytes: null as number | null,
  };
  return {
    state: port,
    port: {
      supported: async () => port.isSupported,
      active: async () => port.isActive,
      start: async (queue: readonly { url: string; bytes: number }[]) => {
        port.queues.push([...queue]);
        port.isActive = queue.length > 0;
        return queue.length;
      },
      stop: async () => {
        port.stopped += 1;
        port.isActive = false;
      },
      downloaded: async () => port.downloadedBytes,
    },
  };
}

interface Harness {
  pc: FakePc;
  db: ReturnType<typeof createDb>;
  caches: ReturnType<typeof createCaches>;
  bg: ReturnType<typeof createBackground>["state"];
  engine: OfflineSyncEngine;
  env: SyncEnv;
  state: { clock: number; online: boolean };
  snapshots: OfflineSyncSnapshot[];
  wipe: ReturnType<typeof vi.fn>;
  canvasThumb: ReturnType<typeof vi.fn>;
  thumbCount(): number;
  copyCount(): number;
}

const engines: OfflineSyncEngine[] = [];

function harness(options: { canvas?: boolean } = {}): Harness {
  const pc = createPc();
  const db = createDb();
  const caches = createCaches();
  const background = createBackground();
  const state = { clock: 1_000_000, online: true };
  const wipe = vi.fn(async () => {});
  const canvasThumb = vi.fn(async () => new Response("canvas"));
  const snapshots: OfflineSyncSnapshot[] = [];
  const env: SyncEnv = {
    fetch: pc.fetch,
    db: db.store,
    caches: caches as unknown as CacheStorage,
    origin: ORIGIN,
    now: () => state.clock,
    online: () => state.online,
    random: () => 0.5,
    background: background.port,
    persist: vi.fn(),
    precacheShell: vi.fn(),
    ...(options.canvas ? { canvasThumb } : {}),
    wipe,
  };
  const engine = new OfflineSyncEngine(env, (snapshot) => snapshots.push(snapshot), { thumbWorkers: 2, copyWorkers: 2 });
  engines.push(engine);
  return {
    pc,
    db,
    caches,
    bg: background.state,
    engine,
    env,
    state,
    snapshots,
    wipe,
    canvasThumb,
    thumbCount: () => caches.store(OFFLINE_THUMBS_CACHE).size,
    copyCount: () => caches.store(OFFLINE_FILES_CACHE).size,
  };
}

/** Makes the engine look at the PC now and waits until it has. Nudging while it works does no harm. */
async function nextCycle(h: Harness): Promise<void> {
  const before = h.pc.log.plan.length;
  await until(() => {
    h.engine.nudge();
    return h.pc.log.plan.length > before;
  }, "the next look at the PC");
  await until(() => h.engine.snapshot.phase !== "syncing", "the pass to end");
  await sleep(20);
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
});

describe("OfflineSyncEngine: what it saves", () => {
  it("saves a thumbnail for every file and a copy of each file the PC has finished, newest first", async () => {
    const h = harness();
    for (let i = 0; i < 5; i++) h.pc.add(i, { state: i < 3 ? "ready" : "pending" });
    h.engine.start();

    await until(() => h.db.copies.size === 3, "three copies");
    await until(() => h.thumbCount() === 5, "five thumbnails");
    expect(h.pc.log.files).toEqual(["Image/1002_1.jpg", "Image/1001_1.jpg", "Image/1000_1.jpg"]);
    expect([...h.db.copies.values()].every((copy) => copy.preset === "img-v2-high" && copy.bytes === 100)).toBe(true);

    await until(() => h.engine.snapshot.copies.done === 3 && h.engine.snapshot.phase === "waiting");
    expect(h.engine.snapshot).toMatchObject({
      phase: "waiting",
      waiting: "preparing",
      copies: { done: 3, planned: 5, pending: 2, failed: 0, bytes: 300 },
      thumbs: { done: 5, total: 5 },
    });
  });

  it("collects copies the PC finishes later without a restart, and never asks twice for one it holds", async () => {
    const h = harness();
    for (let i = 0; i < 5; i++) h.pc.add(i, { state: i < 3 ? "ready" : "pending" });
    h.engine.start();
    await until(() => h.db.copies.size === 3);
    expect(h.pc.log.files).toHaveLength(3);

    h.pc.setState([3, 4], "ready");
    await nextCycle(h);
    await until(() => h.db.copies.size === 5, "the late copies");
    expect(h.pc.log.files).toHaveLength(5);

    await nextCycle(h);
    expect(h.pc.log.files).toHaveLength(5);
    await until(() => h.engine.snapshot.phase === "idle");
    expect(h.engine.snapshot.copies).toMatchObject({ done: 5, pending: 0 });
  });

  it("keeps its copies' counts where the screens that run without it can read them", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.pc.add(3, { state: "pending" });
    h.engine.start();
    await until(() => h.db.copies.size === 3);
    await until(() => h.db.meta?.fileCount === 3);
    expect(h.db.meta).toMatchObject({ fileCount: 3, fileBytes: 300, filePending: 1, fileTotal: 4, imagePreset: "img-v2-high" });
  });

  it("stops taking copies at the budget the PC states, newest first", async () => {
    const h = harness();
    h.pc.budgetBytes = 350;
    for (let i = 0; i < 6; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.db.copies.size === 3);
    await nextCycle(h);
    expect(h.db.copies.size).toBe(3);
    expect([...h.db.copies.keys()].sort()).toEqual(["a/Image/1003_1.jpg", "a/Image/1004_1.jpg", "a/Image/1005_1.jpg"]);
  });

  it("asks the PC again between batches, so a long list is not taken from a stale plan", async () => {
    const h = harness();
    const count = REFRESH_EVERY * 2 + 10;
    for (let i = 0; i < count; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.db.copies.size === count, "all the copies", 8000);
    expect(h.pc.log.plan.length).toBeGreaterThanOrEqual(3);
    expect(new Set(h.pc.log.files).size).toBe(count);
  });

  it("sends where it got to, so the PC answers with what changed, and starts over when the PC restarted", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.db.copies.size === 3);
    await nextCycle(h);
    expect(h.pc.log.plan[0]).toBe("");
    expect(h.pc.log.plan.at(-1)).toMatch(/since=\d+&epoch=e1/);
    expect(h.pc.log.index.at(-1)).toContain("since=v1");

    h.pc.epoch = "e2";
    h.pc.remove(2);
    h.pc.indexVersion = "v2";
    await nextCycle(h);
    await until(() => !h.db.copies.has("a/Image/1002_1.jpg"), "the removed file's copy to go");
    expect(h.caches.store(OFFLINE_FILES_CACHE).has(absolute(copyUrlOf({ account: "a", path: "Image/1002_1.jpg", v: "64-1" })))).toBe(false);
    await nextCycle(h);
    expect(h.pc.log.plan.at(-1)).toMatch(/epoch=e2/);
  });

  it("makes the copies again when the PC's quality changes", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.db.copies.size === 3);
    expect(h.pc.log.files).toHaveLength(3);

    h.pc.imagePreset = "img-v2-compact";
    h.pc.touchAll();
    await nextCycle(h);
    await until(() => h.pc.log.files.length === 6, "the copies to be fetched again");
    await until(() => [...h.db.copies.values()].every((copy) => copy.preset === "img-v2-compact"));
    expect(h.db.copies.size).toBe(3);
  });

  it("downloads videos like pictures and keeps them apart by preset", async () => {
    const h = harness();
    h.pc.add(0);
    h.pc.add(1, { kind: "video", bytes: 5000 });
    h.engine.start();
    await until(() => h.db.copies.size === 2);
    expect(h.db.copies.get("a/Video/1001_1.mp4")).toMatchObject({ kind: "video", preset: "vid-v2-high", bytes: 5000 });
    expect(h.db.copies.get("a/Image/1000_1.jpg")).toMatchObject({ kind: "image", preset: "img-v2-high" });
  });
});

describe("OfflineSyncEngine: what is already on the phone", () => {
  it("adopts copies the service worker stored while the page was closed, and tidies the rest", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.caches.storeCopy(h.pc.entry(0));
    h.caches.storeCopy(h.pc.entry(1));
    h.caches.storeCopy({ account: "a", path: "Image/gone.jpg", v: "1" } as OfflinePlanEntry);
    h.engine.start();

    await until(() => h.db.copies.size === 3);
    expect(h.pc.log.files).toEqual(["Image/1002_1.jpg"]);
    expect(h.caches.store(OFFLINE_FILES_CACHE).has(absolute(copyUrlOf({ account: "a", path: "Image/gone.jpg", v: "1" })))).toBe(false);
    expect(h.db.copies.get("a/Image/1000_1.jpg")).toMatchObject({ preset: "img-v2-high", bytes: 100 });
  });

  it("forgets a copy whose file the browser removed, and fetches it again", async () => {
    const h = harness();
    h.pc.add(0);
    h.pc.add(1);
    h.db.copies.set("a/Image/1000_1.jpg", { id: "a/Image/1000_1.jpg", url: copyUrlOf(h.pc.entry(0)), v: "64-1", kind: "image", preset: "img-v2-high", bytes: 100 });
    h.caches.storeCopy(h.pc.entry(1));
    h.engine.start();
    await until(() => h.pc.log.files.length === 1);
    expect(h.pc.log.files).toEqual(["Image/1000_1.jpg"]);
    await until(() => h.db.copies.size === 2);
  });

  it("drops copies made with another quality or for a file that left the plan, then makes the current ones", async () => {
    const h = harness();
    h.pc.add(0);
    h.caches.storeCopy(h.pc.entry(0));
    const old = { account: "a", path: "Image/old.jpg", v: "64-1" };
    h.caches.storeCopy(old as OfflinePlanEntry);
    h.db.copies.set("a/Image/1000_1.jpg", { id: "a/Image/1000_1.jpg", url: copyUrlOf(h.pc.entry(0)), v: "64-1", kind: "image", preset: "img-v2-compact", bytes: 90 });
    h.db.copies.set("a/Image/old.jpg", { id: "a/Image/old.jpg", url: copyUrlOf(old), v: "64-1", kind: "image", preset: "img-v2-high", bytes: 90 });
    h.engine.start();

    await until(() => h.db.copies.get("a/Image/1000_1.jpg")?.preset === "img-v2-high", "the copy in the current quality");
    expect(h.db.copies.has("a/Image/old.jpg")).toBe(false);
    expect(h.pc.log.files).toEqual(["Image/1000_1.jpg"]);
    expect(h.caches.store(OFFLINE_FILES_CACHE).has(absolute(copyUrlOf(old)))).toBe(false);
  });

  it("shows what is stored before the PC has answered, so the numbers do not start from zero", async () => {
    const h = harness();
    h.pc.down = true;
    h.db.copies.set("a/Image/1.jpg", { id: "a/Image/1.jpg", url: "/x", v: "1", kind: "image", preset: "img-v2-high", bytes: 250 });
    h.db.copies.set("a/Image/2.jpg", { id: "a/Image/2.jpg", url: "/y", v: "1", kind: "image", preset: "img-v2-high", bytes: 750 });
    h.engine.start();
    await until(() => h.engine.snapshot.waiting === "pc");
    expect(h.engine.snapshot.copies).toMatchObject({ done: 2, bytes: 1000 });
  });

  it("removes the caches the first version used", async () => {
    const h = harness();
    h.pc.add(0);
    for (const name of OFFLINE_LEGACY_FILES_CACHES) h.caches.store(name).set(absolute("/old"), new Response("old"));
    h.engine.start();
    await until(() => h.db.copies.size === 1);
    for (const name of OFFLINE_LEGACY_FILES_CACHES) expect(h.caches.stores.has(name)).toBe(false);
  });
});

describe("OfflineSyncEngine: it keeps going", () => {
  it("waits, says the PC is out of reach, and carries on as soon as it is back", async () => {
    const h = harness();
    for (let i = 0; i < 4; i++) h.pc.add(i);
    h.pc.down = true;
    h.engine.start();
    await until(() => h.engine.snapshot.waiting === "pc");
    expect(h.engine.snapshot.phase).toBe("waiting");

    h.pc.down = false;
    h.engine.nudge();
    await until(() => h.db.copies.size === 4, "the copies once the PC is back");
    await until(() => h.engine.snapshot.waiting === null);
  });

  it("stays quiet until the phone has a connection, then starts at once", async () => {
    const h = harness();
    h.state.online = false;
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.engine.snapshot.waiting === "network");
    await sleep(50);
    expect(h.pc.log.index).toEqual([]);
    expect(h.pc.log.files).toEqual([]);

    h.state.online = true;
    h.engine.nudge();
    await until(() => h.db.copies.size === 3);
  });

  it("goes on after the PC fails a request, backing off, and does not lose its place", async () => {
    const h = harness();
    for (let i = 0; i < 4; i++) h.pc.add(i);
    h.pc.fileStatus.set("Image/1002_1.jpg", 503);
    h.engine.start();
    await until(() => h.engine.snapshot.waiting === "pc");

    h.pc.fileStatus.delete("Image/1002_1.jpg");
    h.state.clock += MINUTE;
    await nextCycle(h);
    await until(() => h.db.copies.size === 4, "every copy");
  });

  it("leaves a copy the PC cannot make, reports it, and saves all the others", async () => {
    const h = harness();
    for (let i = 0; i < 4; i++) h.pc.add(i);
    h.pc.fileStatus.set("Image/1001_1.jpg", 422);
    h.engine.start();
    await until(() => h.db.copies.size === 3);
    await nextCycle(h);
    expect(h.db.copies.has("a/Image/1001_1.jpg")).toBe(false);
    expect(h.pc.log.files.filter((path) => path === "Image/1001_1.jpg")).toHaveLength(1);
    expect(h.engine.snapshot.copies).toMatchObject({ done: 3, failed: 1 });
  });

  it("tries again later when the PC says a copy is not there yet, and not before", async () => {
    const h = harness();
    h.pc.add(0);
    h.pc.fileStatus.set("Image/1000_1.jpg", 202);
    h.engine.start();
    await until(() => h.pc.log.files.length === 1);
    await nextCycle(h);
    expect(h.pc.log.files).toHaveLength(1);

    h.pc.fileStatus.delete("Image/1000_1.jpg");
    h.state.clock += 31_000;
    await nextCycle(h);
    await until(() => h.db.copies.size === 1);
  });

  it("gives a failing copy a few more tries, further apart each time, then leaves it for the session", async () => {
    const h = harness();
    h.pc.add(0);
    h.pc.fileStatus.set("Image/1000_1.jpg", 404);
    h.engine.start();
    await until(() => h.pc.log.files.length === 1);

    for (let attempt = 2; attempt <= COPY_MAX_ATTEMPTS; attempt++) {
      await nextCycle(h);
      expect(h.pc.log.files).toHaveLength(attempt - 1);
      h.state.clock += 31 * MINUTE;
      await nextCycle(h);
      await until(() => h.pc.log.files.length === attempt, `attempt ${attempt}`);
    }
    h.state.clock += 31 * MINUTE;
    await nextCycle(h);
    await nextCycle(h);
    expect(h.pc.log.files).toHaveLength(COPY_MAX_ATTEMPTS);
    expect(h.engine.snapshot.copies.failed).toBe(1);
  });

  it("tries a copy again after the PC changes the file, whatever went wrong before", async () => {
    const h = harness();
    h.pc.add(0);
    h.pc.fileStatus.set("Image/1000_1.jpg", 422);
    h.engine.start();
    await until(() => h.pc.log.files.length === 1);
    await nextCycle(h);
    expect(h.pc.log.files).toHaveLength(1);

    h.pc.fileStatus.delete("Image/1000_1.jpg");
    const entry = h.pc.entry(0);
    h.pc.entries.set(entry.id, { ...entry, v: "65-2" });
    h.pc.files[0] = { ...h.pc.files[0]!, v: "65-2" };
    h.pc.seq += 1;
    h.pc.changedAt.set(entry.id, h.pc.seq);
    h.pc.indexVersion = "v2";
    await nextCycle(h);
    await until(() => h.db.copies.get(entry.id)?.v === "65-2");
  });

  it("says the phone is full and carries on once there is room", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.caches.failures.files = "QuotaExceededError";
    h.engine.start();
    await until(() => h.engine.snapshot.waiting === "storage");
    expect(h.db.copies.size).toBe(0);

    h.caches.failures.files = null;
    h.engine.nudge();
    await until(() => h.db.copies.size === 3, "the copies once there is room");
    await until(() => h.engine.snapshot.waiting !== "storage");
  });

  it("waits when the PC has switched the feature off, and starts when it is back on", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.pc.enabled = false;
    h.engine.start();
    await until(() => h.engine.snapshot.phase === "disabled");
    await sleep(50);
    expect(h.pc.log.files).toEqual([]);
    expect(h.pc.log.thumbs).toEqual([]);

    h.pc.enabled = true;
    h.engine.nudge();
    await until(() => h.db.copies.size === 3, "the copies once it is on");
    await until(() => h.thumbCount() === 3);
    expect(h.engine.snapshot.phase).not.toBe("disabled");
  });

  it("reports why the PC is not preparing the rest, and what it cannot do", async () => {
    const h = harness();
    h.pc.add(0);
    h.pc.add(1, { kind: "video", state: "pending", bytes: 4000 });
    h.pc.paused = "download";
    h.pc.ffmpeg = false;
    h.engine.start();
    await until(() => h.db.copies.size === 1);
    await until(() => h.engine.snapshot.phase === "waiting");
    expect(h.engine.snapshot).toMatchObject({ pcPaused: "download", ffmpeg: false, copies: { pending: 1, done: 1 } });
  });

  it("is started once however many times it is asked", async () => {
    const h = harness();
    h.pc.add(0);
    h.engine.start();
    h.engine.start();
    await until(() => h.db.copies.size === 1);
    expect(h.pc.log.index.filter((search) => search === "")).toHaveLength(1);
    expect(h.engine.running).toBe(true);
  });
});

describe("OfflineSyncEngine: thumbnails", () => {
  it("skips a thumbnail the PC has none for, saves the rest, and does not ask for it again at once", async () => {
    const h = harness();
    for (let i = 0; i < 4; i++) h.pc.add(i, { kind: i === 1 ? "video" : "image" });
    h.pc.thumbStatus.set("Video/1001_1.mp4", 404);
    h.engine.start();
    await until(() => h.thumbCount() === 3);
    // Nothing is left to wait for, so the count reaches the total even though one thumbnail does not exist.
    await until(() => h.engine.snapshot.thumbs.done === 4);
    await nextCycle(h);
    await sleep(50);
    expect(h.pc.log.thumbs.filter((path) => path === "Video/1001_1.mp4")).toHaveLength(1);
    expect(h.engine.snapshot.thumbs).toMatchObject({ done: 4, total: 4 });
    expect(h.thumbCount()).toBe(3);
  });

  it("makes a picture thumbnail itself when the PC cannot", async () => {
    const h = harness({ canvas: true });
    h.pc.add(0);
    h.pc.add(1, { kind: "video" });
    h.pc.thumbStatus.set("Image/1000_1.jpg", 501);
    h.pc.thumbStatus.set("Video/1001_1.mp4", 501);
    h.engine.start();
    await until(() => h.thumbCount() === 1);
    expect(h.canvasThumb).toHaveBeenCalledTimes(1);
  });

  it("removes thumbnails of files that left the library", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.thumbCount() === 3);

    const gone = thumbUrlOf(h.pc.files[0]!);
    h.pc.remove(0);
    h.pc.indexVersion = "v2";
    await nextCycle(h);
    await until(() => h.thumbCount() === 2, "the thumbnail of the removed file to go");
    expect(h.caches.store(OFFLINE_THUMBS_CACHE).has(absolute(gone))).toBe(false);
  });

  it("keeps saving thumbnails while the copies are not available", async () => {
    const h = harness();
    for (let i = 0; i < 6; i++) h.pc.add(i);
    for (let i = 0; i < 6; i++) h.pc.fileStatus.set(`Image/${1000 + i}_1.jpg`, 503);
    h.engine.start();
    await until(() => h.thumbCount() === 6);
  });
});

describe("OfflineSyncEngine: control", () => {
  it("does nothing while paused, and goes on from where it was when resumed", async () => {
    const h = harness();
    for (let i = 0; i < 4; i++) h.pc.add(i);
    h.engine.pause();
    h.engine.start();
    await until(() => h.engine.snapshot.phase === "paused");
    await sleep(50);
    expect(h.pc.log.index).toEqual([]);
    expect(h.engine.paused).toBe(true);

    h.engine.resume();
    await until(() => h.db.copies.size === 4);
    expect(h.engine.snapshot.phase).not.toBe("paused");
  });

  it("stops in the middle of a pass when paused, without fetching the rest", async () => {
    const h = harness();
    for (let i = 0; i < 30; i++) h.pc.add(i);
    let seen = 0;
    h.pc.onFile = () => {
      seen += 1;
      if (seen === 3) h.engine.pause();
    };
    h.engine.start();
    await until(() => h.engine.snapshot.phase === "paused");
    await sleep(80);
    const fetched = h.pc.log.files.length;
    expect(fetched).toBeLessThan(10);
    expect(h.db.copies.size).toBeLessThan(10);

    h.pc.onFile = null;
    h.engine.resume();
    await until(() => h.db.copies.size === 30, "every copy after resuming", 8000);
  });

  it("ends promptly even with downloads in flight", async () => {
    const h = harness();
    for (let i = 0; i < 6; i++) h.pc.add(i);
    h.pc.holdFiles = new Promise(() => {});
    h.engine.start();
    await until(() => h.pc.log.files.length >= 1);
    const began = Date.now();
    await h.engine.stop();
    expect(Date.now() - began).toBeLessThan(1500);
    expect(h.engine.running).toBe(false);
  });

  it("can be started again after it stopped", async () => {
    const h = harness();
    h.pc.add(0);
    h.engine.start();
    await until(() => h.db.copies.size === 1);
    await h.engine.stop();
    h.pc.add(1);
    h.pc.indexVersion = "v2";
    h.engine.start();
    await until(() => h.db.copies.size === 2);
  });

  it("wipes the phone and stops for good when the PC no longer knows it", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.db.copies.size === 3);

    h.pc.revoked = true;
    h.engine.nudge();
    await until(() => h.engine.snapshot.phase === "revoked");
    expect(h.wipe).toHaveBeenCalledTimes(1);
    expect(h.engine.running).toBe(false);
    h.engine.start();
    expect(h.engine.running).toBe(false);
  });

  it("forgets everything it knew when reset", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.db.copies.size === 3);
    await h.engine.stop();

    h.db.copies.clear();
    h.db.files = [];
    h.db.meta = null;
    h.caches.stores.clear();
    h.engine.reset();
    expect(h.engine.snapshot).toMatchObject({ copies: { done: 0, bytes: 0, planned: 0 }, thumbs: { done: 0, total: 0 }, lastSyncedAt: null });
  });

  it("tells every change to whoever listens, as a new object each time", async () => {
    const h = harness();
    h.pc.add(0);
    h.engine.start();
    await until(() => h.db.copies.size === 1);
    await until(() => h.engine.snapshot.copies.done === 1);
    expect(h.snapshots.length).toBeGreaterThan(1);
    expect(new Set(h.snapshots).size).toBe(h.snapshots.length);
    expect(h.engine.snapshot.lastSyncedAt).not.toBeNull();
  });
});

describe("OfflineSyncEngine: Android's background downloads", () => {
  const copyUrls = (h: Harness, indexes: number[]) => indexes.map((i) => copyUrlOf(h.pc.entry(i)));

  it("hands the downloads over when the app leaves the screen, and does not fetch them itself meanwhile", async () => {
    const h = harness();
    h.bg.isSupported = true;
    for (let i = 0; i < 6; i++) h.pc.add(i);
    h.pc.holdFiles = new Promise(() => {});
    h.engine.start();
    await until(() => h.pc.log.files.length >= 1);

    await h.engine.handOff();
    expect(h.bg.queues).toHaveLength(1);
    expect(h.bg.queues[0]!.map((item) => item.url)).toEqual(copyUrls(h, [5, 4, 3, 2, 1, 0]));
    expect(h.engine.snapshot.background).toBe(true);

    const requested = h.pc.log.files.length;
    await nextCycle(h);
    await nextCycle(h);
    expect(h.pc.log.files.length).toBe(requested);

    for (let i = 0; i < 6; i++) h.caches.storeCopy(h.pc.entry(i));
    h.pc.holdFiles = null;
    h.bg.isActive = false;
    h.engine.backgroundFinished();
    await nextCycle(h);
    await until(() => h.db.copies.size === 6, "the copies Android stored to be taken in");
    expect(h.pc.log.files.length).toBe(requested);
    expect(h.engine.snapshot.background).toBe(false);
  });

  it("does not hand over when the browser has no such feature, when there is nothing to download, or when paused", async () => {
    const h = harness();
    h.pc.add(0);
    h.engine.start();
    await until(() => h.db.copies.size === 1);

    await h.engine.handOff();
    expect(h.bg.queues).toEqual([]);

    h.bg.isSupported = true;
    await h.engine.handOff();
    expect(h.bg.queues).toEqual([]);

    h.pc.add(1);
    h.pc.indexVersion = "v2";
    h.engine.pause();
    await h.engine.handOff();
    expect(h.bg.queues).toEqual([]);
  });

  it("takes the downloads back when Android's make no progress for a few minutes", async () => {
    const h = harness();
    h.bg.isSupported = true;
    h.bg.isActive = true;
    h.bg.downloadedBytes = 500;
    for (let i = 0; i < 3; i++) h.pc.add(i);
    h.engine.start();
    await until(() => h.engine.snapshot.background === true);
    await nextCycle(h);
    expect(h.pc.log.files).toEqual([]);

    h.state.clock += BACKGROUND_STALL_MS + 1;
    await nextCycle(h);
    await until(() => h.bg.stopped === 1, "the stalled downloads to be stopped");
    await nextCycle(h);
    await until(() => h.db.copies.size === 3, "the page to take over");
    expect(h.engine.snapshot.background).toBe(false);
  });

  it("leaves Android alone while it is making progress", async () => {
    const h = harness();
    h.bg.isSupported = true;
    h.bg.isActive = true;
    h.bg.downloadedBytes = 100;
    h.pc.add(0);
    h.engine.start();
    await until(() => h.engine.snapshot.background === true);
    for (let round = 0; round < 3; round++) {
      h.state.clock += BACKGROUND_STALL_MS;
      h.bg.downloadedBytes! += 100;
      await nextCycle(h);
    }
    expect(h.bg.stopped).toBe(0);
    expect(h.pc.log.files).toEqual([]);
  });

  it("reports local storage errors and IndexedDB quota errors without claiming the PC is unreachable", async () => {
    const h = harness();
    h.pc.add(0);
    const openSpy = vi.spyOn(h.caches, "open").mockRejectedValue(new DOMException("blocked", "SecurityError"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      h.engine.start();
      await until(() => h.engine.snapshot.waiting === "error");
      expect(h.engine.snapshot.errorDetail).toContain("storage:");
      expect(h.engine.snapshot.errorDetail).toContain("SecurityError");

      openSpy.mockRestore();
      vi.spyOn(h.db.store, "applySyncResponse").mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
      h.engine.nudge();
      await until(() => h.engine.snapshot.waiting === "storage");
      expect(h.engine.snapshot.errorDetail).toBeNull();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("falls back to cache.match() when Cache.keys() throws Operation too large on big caches", async () => {
    const h = harness();
    const first = h.pc.add(0);
    const second = h.pc.add(1);
    const third = h.pc.add(2);
    // Pre-populate one thumbnail and one copy, plus one stale record whose copy was evicted.
    const firstFile = h.pc.files[0]!;
    h.caches.store(OFFLINE_THUMBS_CACHE).set(absolute(thumbUrlOf(firstFile)), new Response("thumb"));
    h.caches.storeCopy(first);
    h.db.copies.set(third.id, { id: third.id, url: copyUrlOf(third), v: third.v, kind: third.kind, preset: "img-v2-high", bytes: third.bytes });

    const realOpen = h.caches.open.bind(h.caches);
    vi.spyOn(h.caches, "open").mockImplementation(async (name) => {
      const cache = await realOpen(name);
      return {
        ...cache,
        keys: async () => {
          throw new DOMException("Failed to execute 'keys' on 'Cache': Operation too large.", "AbortError");
        },
      };
    });

    h.engine.start();
    await until(() => h.db.copies.size === 3 && h.engine.snapshot.thumbs.done === 3, "copies and thumbs via match fallback");
    expect(h.engine.snapshot.waiting).toBeNull();
    expect(h.engine.snapshot.errorDetail).toBeNull();
    // Already-cached first thumbnail and first copy must not be re-fetched.
    expect(h.pc.log.thumbs).not.toContain("Image/1000_1.jpg");
    expect(h.pc.log.thumbs).toContain("Image/1001_1.jpg");
    expect(h.pc.log.files).not.toContain(first.path);
    expect(h.pc.log.files).toContain(second.path);
    expect(h.pc.log.files).toContain(third.path);
  });
});
