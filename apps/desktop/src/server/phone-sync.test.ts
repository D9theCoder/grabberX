import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import { checkpointFromIso } from "@grabberx/shared/lib/twitter-id";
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

describe("files from a phone", () => {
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

  it("doesn't take a newer file, which a download of its own left there, for one the phone's download came to", async () => {
    const newer = checkpointFromIso("x", "2026-12-01T00:00:00Z", 0)!;
    await putArchive(box.media, "alice", [`twitter${newer}_0_1`]);
    const answer = await sync.recordPhoneRun(run("done", { startedAt: "2026-11-01T00:00:00.000Z", endedAt: "2026-12-02T00:00:00.000Z" }));
    const saved = await store.getRun((answer.body as unknown as { runId: string }).runId);
    expect(saved?.newestPostId).toBe(checkpointFromIso("x", "2026-11-01T00:00:00.000Z"));
  });

  it("puts a run from a phone whose clock is wrong where it was by the site's clock, and knows it again", async () => {
    const at = { startedAt: "2026-11-06T00:00:00.000Z", endedAt: "2026-11-06T01:00:00.000Z" };
    const log = "[bluesky][info] A post\n[grabberX][info] This phone's clock is 432000 seconds ahead\n";
    const spec = jobSpec({ site: "bluesky", account: "ada.example" }, DEFAULT_ADVANCED);
    const first = await sync.recordPhoneRun(run("arriving", { id: "ada-1", spec, ...at, log }));
    const last = await sync.recordPhoneRun(run("done", { id: "ada-1", spec, ...at, log }));
    expect(last.body).toEqual(first.body);
    const saved = await store.getRun((last.body as unknown as { runId: string }).runId);
    expect(saved).toMatchObject({ startedAt: "2026-11-01T00:00:00.000Z", endedAt: "2026-11-01T01:00:00.000Z" });
  });

  it("goes by the phone's first word on its clock for the start and by its last for the end, and by no post's title", async () => {
    const clock = (seconds: number) => `[grabberX][info] This phone's clock is ${seconds} seconds ahead\n`;
    const save = async (id: string, log: string) => {
      const answer = await sync.recordPhoneRun(run("stopped", { id, spec: jobSpec({ account: "bea" }, DEFAULT_ADVANCED), startedAt: "2026-11-06T00:00:00.000Z", endedAt: "2026-11-06T01:00:00.000Z", log }));
      return store.getRun((answer.body as unknown as { runId: string }).runId);
    };
    expect(await save("bea-1", clock(-432_000) + clock(0))).toMatchObject({ startedAt: "2026-11-11T00:00:00.000Z", endedAt: "2026-11-06T01:00:00.000Z" });
    expect(await save("bea-2", clock(0) + clock(86_400))).toMatchObject({ startedAt: "2026-11-06T00:00:00.000Z", endedAt: "2026-11-05T01:00:00.000Z" });
    expect(await save("bea-3", `[twitter][info] ${clock(86_400)}# /m/bea/${clock(86_400)}`)).toMatchObject({ startedAt: "2026-11-06T00:00:00.000Z", endedAt: "2026-11-06T01:00:00.000Z" });
  });

  it("keeps why a run has no stories, and doesn't take a run of stories alone for one that read the posts", async () => {
    await putArchive(box.media, "ivy", ["instagram100", "instagramstory_200"]);
    const spec = { ...jobSpec({ site: "instagram", account: "ivy", content: ["stories", "posts"] }, DEFAULT_ADVANCED) };
    const both = await sync.recordPhoneRun(run("done", { id: "ivy-1", spec, storyFailed: true, log: "[instagram][error] HTTP redirect to login page\n" }));
    expect(both.status).toBe(200);
    const saved = async (answer: typeof both) => store.getRun((answer.body as unknown as { runId: string }).runId);
    expect(await saved(both)).toMatchObject({ status: "done", storyError: "auth", newestPostId: "100" });
    const only = await sync.recordPhoneRun(run("done", { id: "ivy-2", spec: { ...spec, content: ["stories"] } }));
    expect((await saved(only))?.newestPostId).toBeUndefined();
  });

  it("goes on trying the TikTok posts a phone couldn't get, and stops where the phone's list began", async () => {
    const [missed, saved, newest] = ["7690000000000000001", "7700000000000000001", "7710000000000000001"];
    const log = `[grabberX][info] The newest post is ${newest}\n[grabberX][info] Posts to try again: ${missed}\n`;
    const own = run("done", { spec: jobSpec({ site: "tiktok", account: "tina" }, DEFAULT_ADVANCED), log });
    const { archiveLines } = sync;
    await putArchive(box.media, "tina", [`tiktok${saved}_0_`]);
    await put(box.media, "tina/Video/one.mp4");
    expect((await sync.recordPhoneRun({ ...own, id: "job-9", status: "arriving" })).status).toBe(200);
    expect(await archiveLines("tina")).not.toContain("missed");
    expect((await sync.recordPhoneRun({ ...own, id: "job-9" })).status).toBe(200);
    for (const kind of ["images", "videos"]) expect((await archiveLines("tina"))!.split("\n")).toContain(`tiktokmissed_${missed}_${kind}_1_${Date.parse("2026-01-02T03:10:05.000Z") / 1000}_0`);
    expect((await sync.phoneAccounts()).find((entry) => entry.folder === "tina")?.spec?.advanced.sincePostId).toBe(newest);
  });

  it("keeps the count of tries of a post the PC knows of, and takes a phone's run that failed at some posts only as one that saw all", async () => {
    const [missed, other, newest] = ["7690000000000000001", "7695000000000000001", "7710000000000000001"];
    const said = `[grabberX][info] The newest post is ${newest}\n[grabberX][info] Posts to try again: ${missed} ${other}\n`;
    const first = `1_${Date.parse("2026-01-02T03:10:05.000Z") / 1000}_0`;
    const { archiveLines } = sync;
    const failed = (id: string, log: string) => sync.recordPhoneRun(run("failed", { id, spec: jobSpec({ site: "tiktok", account: "tara" }, DEFAULT_ADVANCED), log }));
    await putArchive(box.media, "tara", ["tiktok7700000000000000001_0_", `tiktokmissed_${missed}_videos_6_1760000000_1`]);
    await put(box.media, "tara/Video/one.mp4");
    const saved = async (answer: Awaited<ReturnType<typeof failed>>) => store.getRun((answer.body as unknown as { runId: string }).runId);

    expect(await saved(await failed("job-10", said))).not.toHaveProperty("sawAll");
    expect((await archiveLines("tara"))!.split("\n").filter((line) => line.includes("missed"))).toEqual([
      `tiktokmissed_${missed}_images_${first}`, `tiktokmissed_${missed}_videos_6_1760000000_1`, `tiktokmissed_${other}_images_${first}`, `tiktokmissed_${other}_videos_${first}`,
    ]);
    expect(await saved(await failed("job-11", `${said}[grabberX][info] Every post was looked at\n`))).toMatchObject({ status: "failed", sawAll: true, newestPostId: newest });
  });

  it("takes a TikTok run from a phone that still knows it as a link, into the same folder", async () => {
    const spec = jobSpec({ site: "url", account: "https://www.tiktok.com/@kim" }, DEFAULT_ADVANCED);
    const answer = await sync.recordPhoneRun(run("done", { id: "kim-1", spec }));
    const saved = await store.getRun((answer.body as unknown as { runId: string }).runId);
    expect(saved?.spec).toMatchObject({ site: "tiktok", account: "kim", folder: "tiktok.com__kim" });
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
  it("holds the PC's runs for a site while a phone is there, and lets go after it left", async () => {
    expect((await sync.phoneLease("p1", { site: "x", state: "going" })).body).toEqual({ ok: true, go: true });
    const waiting = await queue.runQueue.enqueue(jobSpec({ account: "bob", media: "images", simulate: true }, DEFAULT_ADVANCED));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(queue.runQueue.list().find((entry) => entry.id === waiting.id)?.status).toBe("queued");
    expect(queue.runQueue.holdOf(waiting.id)).toMatch(/phone is downloading from X/);

    await sync.phoneLease("p1", { site: "x", state: "end" });
    await queue.runQueue.waitFor(waiting.id);
    expect(hold.phoneIsUsing("x")).toBe(false);

    await sync.phoneLease("p1", { site: "www.tiktok.com", state: "going" });
    expect(hold.phoneIsUsing("tiktok")).toBe(true);
    await sync.phoneLease("p1", { site: "www.tiktok.com", state: "end" });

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
