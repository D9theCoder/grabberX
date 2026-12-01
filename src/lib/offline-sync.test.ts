import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexFile } from "@/lib/offline";
import { BACKGROUND_START_TIMEOUT_MS } from "@/lib/offline-background";
import { LAST_AUTOSYNC_KEY } from "@/lib/offline-db";
import type { OfflineDb, OfflineSyncMeta } from "@/lib/offline-db";
import { runOfflineSync, shouldAutoSync } from "@/lib/offline-sync";

const ORIGIN = "https://phone.test";

function indexFiles(count: number, ready: (i: number) => boolean): OfflineIndexFile[] {
  return Array.from({ length: count }, (_, i) => {
    const filename = `${1000 + i}.jpg`;
    return {
      id: `acct/${filename}`,
      account: "acct",
      folder: "",
      filename,
      kind: "image",
      size: 100,
      mtime: 1,
      v: "64-1",
      offline: { bytes: 100, ready: ready(i), preset: "img" },
    };
  });
}

function fakePc(
  files: OfflineIndexFile[],
  options: { evicted?: (name: string) => boolean; headers?: Record<string, string> } = {},
) {
  const indexRequests: string[] = [];
  const fileRequests: string[] = [];
  const fetch = vi.fn(async (input: string) => {
    const url = new URL(input, ORIGIN);
    if (url.pathname === "/m/api/offline/index") {
      indexRequests.push(url.search);
      return Response.json(
        {
          ok: true,
          enabled: true,
          version: "v1",
          generatedAt: "",
          incremental: false,
          accounts: [],
          files,
          totalFiles: files.length,
          phoneBudgetBytes: 1_000_000,
        },
        { headers: options.headers },
      );
    }
    if (url.pathname === "/m/api/offline/thumb") return new Response("thumb");
    const name = url.searchParams.get("path")!;
    fileRequests.push(name);
    if (options.evicted?.(name)) return new Response(null, { status: 202, headers: { "retry-after": "1" } });
    return new Response("copy", { headers: { "content-length": "100" } });
  });
  return { fetch, indexRequests, fileRequests };
}

function fakeDb(): OfflineDb {
  let meta: OfflineSyncMeta | null = null;
  let stored: OfflineIndexFile[] = [];
  return {
    getMeta: async () => meta,
    setMeta: async (next: OfflineSyncMeta) => void (meta = next),
    listFiles: async () => stored,
    applySyncResponse: async (response: { version: string; files: OfflineIndexFile[]; phoneBudgetBytes: number }, at: number) => {
      stored = response.files;
      meta = {
        key: "sync",
        indexVersion: response.version,
        lastSyncedAt: at,
        totalFiles: stored.length,
        thumbCount: 0,
        enabled: true,
        phoneBudgetBytes: response.phoneBudgetBytes,
      };
      return meta;
    },
    clear: async () => {},
  } as unknown as OfflineDb;
}

function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const absolute = (key: string | Request) => new URL(typeof key === "string" ? key : key.url, ORIGIN).href;
  return {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        keys: async () => [...store.keys()].map((url) => ({ url })),
        match: async (key: string | Request) => store.get(absolute(key))?.clone(),
        put: async (key: string, response: Response) => void store.set(absolute(key), response),
        delete: async (key: string | Request) => store.delete(absolute(key)),
      };
    },
    delete: async (name: string) => stores.delete(name),
  };
}

describe("runOfflineSync", () => {
  let localValues: Map<string, string>;

  beforeEach(() => {
    localValues = new Map();
    vi.stubGlobal("window", {
      location: { origin: ORIGIN },
      localStorage: {
        getItem: (key: string) => localValues.get(key) ?? null,
        setItem: (key: string, value: string) => void localValues.set(key, value),
        removeItem: (key: string) => void localValues.delete(key),
      },
    });
    vi.stubGlobal("caches", fakeCaches());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("saves the copies the PC has finished and never asks for the others", async () => {
    const pc = fakePc(indexFiles(60, (i) => i < 25));
    vi.stubGlobal("fetch", pc.fetch);
    const db = fakeDb();

    const outcome = await runOfflineSync({ db });

    expect(outcome).toMatchObject({ status: "done", filesCached: 25, filesTotal: 60, filesPending: 35, filesFailed: 0 });
    expect(pc.fileRequests).toHaveLength(25);
    expect(new Set(pc.fileRequests).size).toBe(25);
    expect(pc.indexRequests).toEqual(["?prepare=1"]);
    expect((await db.getMeta())?.filePending).toBe(35);
    expect(localValues.has(LAST_AUTOSYNC_KEY)).toBe(true);
  });

  it("does not ask again for a copy it already holds", async () => {
    const pc = fakePc(indexFiles(10, () => true));
    vi.stubGlobal("fetch", pc.fetch);
    const db = fakeDb();

    await runOfflineSync({ db });
    const second = await runOfflineSync({ db });

    expect(second).toMatchObject({ status: "done", filesCached: 10, filesPending: 0 });
    expect(pc.fileRequests).toHaveLength(10);
    expect(pc.indexRequests[1]).toBe("?prepare=1&since=v1");
  });

  it("leaves a copy the PC has since dropped for a later sync", async () => {
    const pc = fakePc(indexFiles(5, () => true), { evicted: (name) => name === "1002.jpg" });
    vi.stubGlobal("fetch", pc.fetch);

    const outcome = await runOfflineSync({ db: fakeDb() });

    expect(outcome).toMatchObject({ status: "done", filesCached: 4, filesPending: 1 });
    expect(pc.fileRequests).toHaveLength(5);
  });

  it("reports files the PC cannot convert and why it is not preparing the rest", async () => {
    const files = indexFiles(4, (i) => i === 0);
    delete files[3]!.offline;
    files[3]!.noCopy = true;
    const pc = fakePc(files, { headers: { "x-offline-paused": "battery" } });
    vi.stubGlobal("fetch", pc.fetch);

    const outcome = await runOfflineSync({ db: fakeDb() });

    expect(outcome).toMatchObject({
      status: "done",
      filesCached: 1,
      filesTotal: 3,
      filesPending: 2,
      filesFailed: 1,
      preparePaused: "battery",
    });
  });

  function fakeBackground() {
    const started: string[][] = [];
    let active = false;
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: async () => ({
          active: {},
          backgroundFetch: {
            get: async () => (active ? { abort: async () => true } : undefined),
            fetch: async (_id: string, urls: string[]) => {
              started.push(urls);
              active = true;
            },
          },
        }),
      },
    });
    return started;
  }

  it("hands many copies to the background download and does not fetch them itself", async () => {
    const pc = fakePc(indexFiles(40, () => true));
    vi.stubGlobal("fetch", pc.fetch);
    const started = fakeBackground();
    const db = fakeDb();

    const outcome = await runOfflineSync({ db });
    const second = await runOfflineSync({ db });

    expect(outcome).toMatchObject({ status: "done", filesInBackground: 40, filesCached: 0 });
    expect(second).toMatchObject({ status: "done", filesInBackground: 40 });
    expect(started).toHaveLength(1);
    expect(started[0]).toHaveLength(40);
    expect(pc.fileRequests).toEqual([]);
  });

  it("downloads a handful itself rather than showing a notification for them", async () => {
    const pc = fakePc(indexFiles(3, () => true));
    vi.stubGlobal("fetch", pc.fetch);
    const started = fakeBackground();

    const outcome = await runOfflineSync({ db: fakeDb() });

    expect(outcome).toMatchObject({ status: "done", filesInBackground: 0, filesCached: 3 });
    expect(started).toEqual([]);
  });

  it("downloads the copies itself when the browser never starts the background download", async () => {
    vi.useFakeTimers();
    try {
      const abort = vi.fn(async () => true);
      let registered = false;
      const start = vi.fn(() => {
        registered = true;
        return new Promise<never>(() => {});
      });
      vi.stubGlobal("navigator", {
        serviceWorker: {
          getRegistration: async () => ({
            active: {},
            backgroundFetch: { get: async () => (registered ? { abort } : undefined), fetch: start },
          }),
        },
      });
      const pc = fakePc(indexFiles(30, () => true));
      vi.stubGlobal("fetch", pc.fetch);

      const running = runOfflineSync({ db: fakeDb() });
      await vi.waitFor(() => expect(start).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(BACKGROUND_START_TIMEOUT_MS);

      await expect(running).resolves.toMatchObject({ status: "done", filesInBackground: 0, filesCached: 30 });
      expect(abort).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("syncs again sooner when copies are still to come", () => {
    localValues.set(LAST_AUTOSYNC_KEY, "1000");
    expect(shouldAutoSync(1000 + 90_000)).toBe(false);
    expect(shouldAutoSync(1000 + 90_000, 60_000)).toBe(true);
  });
});
