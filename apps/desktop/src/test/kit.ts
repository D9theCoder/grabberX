import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, vi } from "vitest";
import type { JobSpec, Run, Settings } from "@grabberx/shared/lib/spec";

export interface Sandbox {
  root: string;
  home: string;
  media: string;
  remove: () => Promise<void>;
}

/** Fresh temporary state and library folders, named by `GATHER_HOME` and `GATHER_MEDIA_ROOT`. */
export async function makeSandbox(): Promise<Sandbox> {
  const root = await mkdtemp(join(tmpdir(), "gather-test-"));
  const [home, media] = [join(root, "home"), join(root, "library")];
  await mkdir(home);
  await mkdir(media);
  process.env.GATHER_HOME = home;
  process.env.GATHER_MEDIA_ROOT = media;
  const remove = async () => {
    delete process.env.GATHER_HOME;
    delete process.env.GATHER_MEDIA_ROOT;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  return { root, home, media, remove };
}

/** One sandbox for the whole file. Its paths are filled in before the file's own `beforeAll` hooks run. */
export function fileSandbox(): Sandbox {
  const box = {} as Sandbox;
  beforeAll(async () => {
    Object.assign(box, await makeSandbox());
  });
  afterAll(() => box.remove());
  return box;
}

/** Writes a file under `root`, making its folders. */
export async function put(root: string, path: string, data: string | Buffer = "x"): Promise<string> {
  const full = join(root, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, data);
  return full;
}

/** An account folder whose archive holds these entries, as gallery-dl writes it. */
export async function putArchive(root: string, folder: string, entries: readonly string[]): Promise<void> {
  const full = await put(root, `${folder}/archive.sqlite3`, "");
  const db = new DatabaseSync(full);
  try {
    db.exec("BEGIN");
    db.exec("CREATE TABLE archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
    const insert = db.prepare("INSERT INTO archive (entry) VALUES (?)");
    for (const entry of entries) insert.run(entry);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

export async function listen(handler?: RequestListener): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return { server, port: (server.address() as AddressInfo).port, close };
}

/** Waits until `check` returns something truthy. */
export const until = (check: () => unknown, timeout = 5000) =>
  vi.waitFor(async () => expect(await check()).toBeTruthy(), { timeout, interval: 10 });

export function settingsOf(overrides: Partial<Settings> = {}): Settings {
  return {
    galleryDlPath: "fake-gallery-dl.exe",
    mediaRoot: "D:\\Photos\\p\\scrapper",
    cookies: { browser: "firefox" },
    defaultMedia: "all",
    defaultLayout: { kind: "byType" },
    historyRetention: 200,
    concurrency: 1,
    schedule: { enabled: false, frequency: { kind: "daily", time: "03:00" } },
    pausedAccounts: [],
    closeToTray: true,
    groupPosts: true,
    saveCaptions: false,
    skipQuietAccounts: true,
    storyUpdates: "account",
    removeEmptyAccounts: false,
    xList: "",
    thumbCacheMB: 1024,
    minFreeGB: 0,
    ...overrides,
  };
}

export function jobSpec(overrides: Partial<JobSpec> = {}, advanced: Partial<JobSpec["advanced"]> = {}): JobSpec {
  return {
    site: "x",
    account: "username",
    media: "all",
    layout: { kind: "byType" },
    simulate: false,
    ...overrides,
    advanced: {
      imageSize: "orig",
      retweets: false,
      replies: false,
      writeMetadata: false,
      noSkip: false,
      cookies: { browser: "firefox" },
      ...advanced,
    },
  };
}

/** A run record. Its id starts with the time it began, as the queue's ids do. */
export function runOf(id: string, spec: JobSpec, overrides: Partial<Run> = {}): Run {
  return {
    id,
    spec,
    steps: [],
    status: "done",
    stepIndex: 0,
    counts: { saved: 0, skipped: 0, failed: 0 },
    startedAt: `${id.slice(0, 10)}T${id.slice(11, 13)}:${id.slice(14, 16)}:${id.slice(17, 19)}.000Z`,
    ...overrides,
  };
}
