import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PhoneAction, PhoneActionResult } from "@grabberx/shared/lib/mobile-actions";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import { filesStamp } from "@grabberx/shared/lib/queued-changes";
import type { QueuedChange, QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fileSandbox, put, putArchive } from "@/test/kit";

const box = fileSandbox();
const busy = vi.hoisted(() => ({ folder: "" }));
vi.mock("@/server/run-queue", () => ({
  runQueue: { whenReady: async () => {}, list: () => [], findActive: (folder: string) => (folder === busy.folder ? { id: "1", status: "running" } : undefined) },
}));

const { takeInQueued } = await import("@/server/mobile/queued");
const { getOfflineIndexSnapshot } = await import("@/server/offline/index");
const { deleteAccountFolder } = await import("@/server/account-removal");
const { recycleAccountFiles } = await import("@/server/file-commands");
const { renameAccountFolder } = await import("@/server/library-commands");
const { nameNow } = await import("@/server/phone-changes");
const { forgetTrees } = await import("@/server/media-tree");

let bin: string;
beforeAll(() => {
  bin = join(box.root, "bin");
  process.env.GATHER_TEST_RECYCLE_DIR = bin;
});
afterAll(() => {
  delete process.env.GATHER_TEST_RECYCLE_DIR;
});

const exists = async (path: string) => (await stat(join(box.media, path)).catch(() => null)) !== null;
const view = { settings: { concurrency: 1, defaultMedia: "all", schedule: { enabled: true, frequency: { kind: "daily", time: "03:00" } } } as Record<string, unknown>, drive: {} };
const asked: string[] = [];

async function act(action: PhoneAction): Promise<PhoneActionResult> {
  asked.push(action.action);
  if (action.action === "account.delete") return { ok: true, ...(await deleteAccountFolder(action.account)) } as PhoneActionResult;
  if (action.action === "files.delete") return { ok: true, ...(await recycleAccountFiles(action.account, action.paths)) };
  if (action.action === "account.rename") {
    const result = await renameAccountFolder(action.account, action.to);
    return result.ok ? { ok: true, folder: result.data.folder } : result;
  }
  if (action.action === "settings.save") Object.assign(view.settings, action.patch);
  return { ok: true };
}
let ids = 0;
const newId = () => (++ids).toString(16).padStart(32, "0");
const send = (change: QueuedChange, id = newId()): Promise<QueuedOutcome> => takeInQueued("phone", id, change, { act, view: async () => view });
const versions = async () => {
  forgetTrees();
  const { files } = await getOfflineIndexSnapshot();
  return files.filter((file) => file.account === "alice").map((file) => ({ path: offlineRelPath(file.folder, file.filename), v: file.v, id: file.id }));
};

beforeEach(async () => {
  busy.folder = "";
  asked.length = 0;
  for (const name of await readdir(box.media).catch(() => [])) await rm(join(box.media, name), { recursive: true, force: true });
  await putArchive(box.media, "alice", ["twitter1_1"]);
  await put(box.media, "alice/Image/1_1.jpg", "one");
  await put(box.media, "alice/Image/2_1.jpg", "two");
});

describe("a delete made away from the PC", () => {
  it("takes only the files that are as the phone saw them, and the changed ones once the person said yes to what is there now", async () => {
    const files = (await versions()).map(({ path, v }) => ({ path, v }));
    await put(box.media, "alice/Image/2_1.jpg", "two, edited on the PC");
    const id = newId();
    const outcome = await send({ action: "files.delete", account: "alice", files }, id);
    expect(outcome).toMatchObject({ state: "ask", deleted: ["Image/1_1.jpg"], now: { files: [{ path: "Image/2_1.jpg" }] } });
    expect(await exists("alice/Image/2_1.jpg")).toBe(true);

    // Changed once more before the yes arrives: asked again.
    const { now } = outcome as Extract<QueuedOutcome, { state: "ask" }>;
    await put(box.media, "alice/Image/2_1.jpg", "edited a second time");
    const again = await send(now, id);
    expect(again.state).toBe("ask");
    expect(await send((again as typeof outcome & { now: QueuedChange }).now, id)).toMatchObject({ state: "done", deleted: ["Image/2_1.jpg"] });
    expect(await exists("alice/Image/2_1.jpg")).toBe(false);
    expect((await readdir(bin)).filter((name) => name.startsWith("$R")).length).toBe(2);
  });

  it("of a whole folder waits for a yes when files came or changed since, and for a download in it to end", async () => {
    const before = await versions();
    const saw = { files: before.length, stamp: filesStamp(before, "alice") };
    busy.folder = "alice";
    expect((await send({ action: "account.delete", account: "alice", saw })).state).toBe("later");
    busy.folder = "";
    await put(box.media, "alice/Image/3_1.jpg", "new");
    forgetTrees();
    const outcome = await send({ action: "account.delete", account: "alice", saw });
    expect(outcome).toMatchObject({ state: "ask", why: "alice has 1 more file on the PC than when you deleted it here." });
    expect(await exists("alice")).toBe(true);
    expect((await send((outcome as Extract<QueuedOutcome, { state: "ask" }>).now)).state).toBe("done");
    expect(await exists("alice")).toBe(false);
    // The answer got lost: gone is what was asked for.
    expect((await send({ action: "account.delete", account: "alice", saw })).state).toBe("done");
  });
});

describe("a change made away from the PC", () => {
  it("is done once, however often the phone asks", async () => {
    const id = newId();
    const change = { action: "account.pause", account: "alice", paused: true } as const;
    expect(await send(change, id)).toEqual({ state: "done" });
    expect(await send(change, id)).toEqual({ state: "done" });
    expect(asked).toEqual(["account.pause"]);
  });

  it("of a setting goes through beside other changes, and asks where the PC changed the same one", async () => {
    view.settings.concurrency = 1;
    view.settings.defaultMedia = "images";
    expect((await send({ action: "settings.save", patch: { concurrency: 3 }, saw: { concurrency: 1 } })).state).toBe("done");
    expect(view.settings).toMatchObject({ concurrency: 3, defaultMedia: "images" });
    const outcome = await send({ action: "settings.save", patch: { concurrency: 2 }, saw: { concurrency: 1 } });
    expect(outcome).toMatchObject({ state: "ask", now: { saw: { concurrency: 3 } } });
    expect(view.settings.concurrency).toBe(3);
    expect((await send((outcome as Extract<QueuedOutcome, { state: "ask" }>).now)).state).toBe("done");
    expect(view.settings.concurrency).toBe(2);
    // The same on both sides is no clash, in whatever order its fields come.
    const schedule = { frequency: { time: "03:00", kind: "daily" }, enabled: true };
    expect(await send({ action: "settings.save", patch: { schedule }, saw: { schedule: { ...schedule, enabled: false } } })).toEqual({ state: "done" });
  });

  it("of a folder's name keeps files the phone sends under the old one together, and never writes over another folder", async () => {
    await putArchive(box.media, "bob", ["twitter1_1"]);
    expect((await send({ action: "account.rename", account: "alice", to: "bob" })).state).toBe("no");
    expect(await send({ action: "account.rename", account: "alice", to: "carol" })).toEqual({ state: "done", folder: "carol" });
    expect(await send({ action: "account.rename", account: "alice", to: "carol" })).toEqual({ state: "done", folder: "carol" });
    expect((await send({ action: "account.rename", account: "alice", to: "dave" })).state).toBe("no");
    expect(await nameNow("alice", exists)).toBe("carol");
    await putArchive(box.media, "alice", ["twitter1_1"]);
    expect(await nameNow("alice", exists)).toBe("alice");
  });
});
