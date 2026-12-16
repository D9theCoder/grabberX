import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import { fileSandbox, jobSpec, put, putArchive } from "@/test/kit";

const box = fileSandbox();
let sync: typeof import("@/server/phone-sync");
let hold: typeof import("@/server/phone-hold");
let store: typeof import("@/server/store");
let queue: typeof import("@/server/run-queue");

beforeAll(async () => {
  [sync, hold, store, queue] = await Promise.all([
    import("@/server/phone-sync"),
    import("@/server/phone-hold"),
    import("@/server/store"),
    import("@/server/run-queue"),
  ]);
  await queue.runQueue.whenReady();
});

beforeEach(async () => {
  for (const name of await readdir(box.media)) await rm(join(box.media, name), { recursive: true, force: true });
});
afterEach(() => hold.releasePhone("p1"));

const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const ENTRY = "twitter1800000000000000001_0_1";

function sendPart(data: string, extra: Record<string, string> = {}, body = data) {
  const query = new URLSearchParams({
    account: "alice",
    path: "Image/pic.jpg",
    size: String(data.length),
    mtime: "1700000000000",
    sha256: hash(data),
    offset: "0",
    entry: ENTRY,
    ...extra,
  });
  return sync.receivePhoneFile(query, Readable.from([Buffer.from(body)]) as unknown as IncomingMessage);
}

const entries = (folder = "alice") => {
  const db = new DatabaseSync(join(box.media, folder, "archive.sqlite3"), { readOnly: true });
  try {
    return db.prepare("SELECT entry FROM archive ORDER BY entry").all().map((row) => row.entry);
  } finally {
    db.close();
  }
};
const picture = () => readFile(join(box.media, "alice/Image/pic.jpg"), "utf8");

describe("files from a phone", () => {
  it("puts a file in a new account, with its time and its archive entry", async () => {
    expect((await sendPart("hello")).body).toEqual({ ok: true, done: true, result: "added" });
    expect(await picture()).toBe("hello");
    expect((await stat(join(box.media, "alice/Image/pic.jpg"))).mtimeMs).toBe(1_700_000_000_000);
    expect(entries()).toEqual([ENTRY]);
  });

  it("goes on from the part that is here, and says where that is", async () => {
    expect((await sendPart("hello", {}, "he")).body).toEqual({ ok: true, done: false, have: 2 });
    expect((await sendPart("hello", { offset: "4" }, "o")).body).toEqual({ ok: true, done: false, have: 2 });
    expect((await sendPart("hello", { offset: "2" }, "llo")).body).toMatchObject({ result: "added" });
    expect(await picture()).toBe("hello");
  });

  it("throws away a file that arrived damaged", async () => {
    expect((await sendPart("hello", {}, "hellO")).status).toBe(422);
    await expect(picture()).rejects.toThrow();
    expect((await sendPart("hello")).body).toMatchObject({ result: "added" });
  });

  it("refuses more bytes than the file has and keeps what was there", async () => {
    await sendPart("hello", {}, "he");
    expect((await sendPart("hello", { offset: "2" }, "llo and more")).status).toBe(413);
    expect((await sendPart("hello", { offset: "2" }, "llo")).body).toMatchObject({ result: "added" });
  });

  it("never replaces a file that is here, and adds its entry", async () => {
    await putArchive(box.media, "alice", ["twitter1_0_1"]);
    await put(box.media, "alice/Image/pic.jpg", "mine!");
    expect((await sendPart("hello")).body).toMatchObject({ result: "kept" });
    expect(await picture()).toBe("mine!");
    expect((await sendPart("mine!")).body).toMatchObject({ result: "had" });
    expect(entries()).toEqual([ENTRY, "twitter1_0_1"]);
  });

  it("leaves a file deleted on the PC deleted", async () => {
    await putArchive(box.media, "alice", [ENTRY]);
    expect((await sendPart("hello")).body).toMatchObject({ result: "deleted" });
    await expect(picture()).rejects.toThrow();
  });

  it.each([
    ["a way out of the folder", { path: "../bob/pic.jpg" }],
    ["a way out by the account", { account: ".." }],
    ["an absolute path", { path: "C:/pic.jpg" }],
    ["something that isn't media", { path: "Image/run.exe" }],
    ["the archive", { path: "archive.sqlite3" }],
    ["an empty file", { size: "0" }],
  ])("refuses %s", async (_name, extra) => {
    expect((await sendPart("hello", extra)).status).toBe(400);
    expect((await readdir(box.media)).filter((name) => name !== "alice")).toEqual([]);
  });
});

describe("a phone's runs", () => {
  const run = (status: string, extra: object = {}) => ({
    id: "job-1",
    spec: jobSpec({ account: "alice", media: "all" }, DEFAULT_ADVANCED),
    status,
    counts: { saved: 2, skipped: 0, failed: 0 },
    startedAt: "2026-01-02T03:04:05.000Z",
    endedAt: "2026-01-02T03:10:05.000Z",
    log: "line\n",
    ...extra,
  });

  it("keeps the account's older checkpoint until every file is here, then moves on", async () => {
    const old = "twitter1700000000000000001_0_1";
    await putArchive(box.media, "alice", [old]);
    await put(box.media, "alice/Image/old.jpg");
    await store.saveRun({
      ...run("done"),
      id: "2026-01-01T00-00-00_alice",
      status: "done",
      steps: [],
      stepIndex: 0,
      newestPostId: "1700000000000000001",
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:01:00.000Z",
    } as never);

    const cutoff = async () => (await sync.phoneAccounts()).find((entry) => entry.folder === "alice")?.spec?.advanced.sincePostId;
    expect(await cutoff()).toBe("1700000000000000001");

    const first = await sync.recordPhoneRun(run("arriving"));
    expect(first.status).toBe(200);
    // The newest file came, the ones before it did not.
    await sendPart("hello");
    expect(await cutoff()).toBe("1700000000000000001");

    const last = await sync.recordPhoneRun(run("done"));
    expect(last.body).toEqual(first.body);
    expect(await cutoff()).toBe("1800000000000000001");
    const saved = await store.getRun((last.body as unknown as { runId: string }).runId);
    expect(saved).toMatchObject({ status: "done", phone: true, newestPostId: "1800000000000000001" });
  });

  it("refuses a run the Download page would refuse", async () => {
    const bad = run("done", { spec: { ...run("done").spec, account: "../x" } });
    expect((await sync.recordPhoneRun(bad)).status).toBe(400);
  });

  it("lists an account's archive, and none for a folder that isn't one", async () => {
    await putArchive(box.media, "alice", ["twitter1_0_1", "twitter2_0_1"]);
    expect((await sync.archiveLines("alice"))?.trim().split("\n").sort()).toEqual(["twitter1_0_1", "twitter2_0_1"]);
    expect(await sync.archiveLines("bob")).toBeNull();
    expect(await sync.archiveLines("../alice")).toBeNull();
  });
});

describe("whose turn it is", () => {
  it("holds the PC's runs for a site while a phone is there, and lets go after", async () => {
    expect((await sync.phoneLease("p1", { site: "x", state: "going" })).body).toEqual({ ok: true, go: true });
    const waiting = await queue.runQueue.enqueue(jobSpec({ account: "bob", media: "images", simulate: true }, DEFAULT_ADVANCED));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(queue.runQueue.list().find((entry) => entry.id === waiting.id)?.status).toBe("queued");
    expect(queue.runQueue.holdOf(waiting.id)).toMatch(/phone is downloading from X/);

    await sync.phoneLease("p1", { site: "x", state: "end" });
    await queue.runQueue.waitFor(waiting.id);
    expect(hold.phoneIsUsing("x")).toBe(false);
  });

  it("forgets a phone that went away", () => {
    hold.holdForPhone("p1", "x", 0);
    expect(hold.phoneIsUsing("x", hold.PHONE_HOLD_MS - 1)).toBe(true);
    expect(hold.phoneIsUsing("x", hold.PHONE_HOLD_MS + 1)).toBe(false);
  });
});

describe("how the PC reaches the site", () => {
  it("keeps the PC's own sign-in, proxy and parallel downloads for its next update", async () => {
    await putArchive(box.media, "carol", []);
    const own = { ...DEFAULT_ADVANCED, cookies: { browser: "edge" as const }, proxy: "http://127.0.0.1:9", writeMetadata: true };
    const spec = jobSpec({ account: "carol", media: "all" }, own);
    const times = { startedAt: "2026-02-01T00:00:00.000Z", endedAt: "2026-02-01T00:01:00.000Z" };
    const counts = { saved: 1, skipped: 0, failed: 0 };
    await store.saveRun({ id: "2026-02-01T00-00-00_carol", spec, status: "done", steps: [], stepIndex: 0, counts, ...times } as never);
    const phoneSpec = { ...spec, advanced: { ...DEFAULT_ADVANCED, cookies: { browser: "none" }, proxy: "http://10.0.0.1:1" } };
    await sync.recordPhoneRun({ id: "j", spec: phoneSpec, status: "done", counts, startedAt: "2026-02-02T00:00:00.000Z", endedAt: "2026-02-02T00:01:00.000Z" });
    const next = (await sync.phoneAccounts()).find(({ folder }) => folder === "carol")!.spec!;
    expect(next.advanced).toMatchObject({ cookies: { browser: "edge" }, proxy: "http://127.0.0.1:9", writeMetadata: true });
  });
});
