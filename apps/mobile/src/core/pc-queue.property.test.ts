import { queuedRequestSchema } from "@grabberx/shared/lib/queued-changes";
import type { QueuedChange, QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { fc, holds } from "@grabberx/shared/testing/property";
import { describe, expect, it } from "vitest";
import type { PcSettings } from "./api";
import type { Listing } from "./listing";
import { allowed, linkedNow, nameShown, NO_QUEUE, nextToSend, parseQueue, pausedNow, settingsChange, settled, withChange, withoutEntry, withQueue, withQueuedSettings } from "./pc-queue";
import type { PcQueue } from "./pc-queue";

const ACCOUNTS = ["alice", "bob"] as const;
const PATHS = ["Image/1.jpg", "Image/2.jpg", "3.mp4"] as const;
const listing = {
  accounts: ACCOUNTS.map((folder) => ({ folder, imageCount: 2, videoCount: 1, totalBytes: 3 })),
  files: ACCOUNTS.flatMap((account) => PATHS.map((path) => ({ id: `${account}/${path}`, account, folder: "", filename: path, kind: path.endsWith("mp4") ? "video" : "image", size: 1, mtime: 1, v: "1-1" }))),
} as unknown as Listing;

let ids = 0;
const newId = () => (++ids).toString(16).padStart(32, "0");

const account = fc.constantFrom(...ACCOUNTS);
const change: fc.Arbitrary<QueuedChange> = fc.oneof(
  fc.record({ action: fc.constant("account.pause" as const), account, paused: fc.boolean() }),
  fc.record({ action: fc.constant("account.set" as const), account, linked: fc.record({ site: fc.constantFrom("x" as const, "tiktok" as const), account: fc.constantFrom("one", "two") }), saw: fc.constant(null) }),
  fc.record({ action: fc.constant("account.rename" as const), account, to: fc.constantFrom("alice", "carol", "dave") }),
  fc.record({ action: fc.constant("files.delete" as const), account, files: fc.subarray([...PATHS], { minLength: 1 }).map((paths) => paths.map((path) => ({ path, v: "1-1" }))) }),
  fc.record({ action: fc.constant("account.delete" as const), account, saw: fc.constant({ files: 3, stamp: "a-b" }) }),
  fc.record({ action: fc.constant("settings.save" as const), patch: fc.record({ concurrency: fc.integer({ min: 1, max: 3 }), saveCaptions: fc.boolean() }, { requiredKeys: [] }), saw: fc.constant({ concurrency: 1, saveCaptions: true }) }),
);
const queueOf = (changes: readonly QueuedChange[]) => changes.reduce<PcQueue>((queue, one) => withChange(queue, one, 1, newId), NO_QUEUE);

describe("changes that wait for the PC", () => {
  holds("the phone shows the last word on each thing at once, also after a restart, and what it sends is what the PC reads", [fc.array(change, { maxLength: 12 })], (changes) => {
    const queue = parseQueue(JSON.stringify(queueOf(changes)));
    const deleted = new Set<string>();
    const paused = new Map<string, boolean>();
    for (const one of changes) {
      if (one.action === "account.pause") paused.set(one.account, one.paused);
      if (one.action === "files.delete") for (const { path } of one.files) deleted.add(`${one.account}/${path}`);
    }
    const gone = new Set(queue.flatMap(({ change: one }) => (one.action === "account.delete" ? [one.account] : [])));
    for (const one of changes) if (one.action === "account.delete") expect(gone.has(one.account)).toBe(true);
    const shown = withQueue(listing, queue);
    expect(shown.files.map((file) => file.id)).toEqual(listing.files.filter((file) => !gone.has(file.account) && !deleted.has(file.id)).map((file) => file.id));
    expect(shown.accounts.map(({ folder }) => folder)).toEqual(ACCOUNTS.filter((folder) => !gone.has(folder)));
    for (const folder of ACCOUNTS) if (!gone.has(folder)) expect(pausedNow(queue, folder, false)).toBe(paused.get(folder) ?? false);
    expect(new Set(queue.map(({ id }) => id)).size).toBe(queue.length);
    for (const { id, change: one } of queue) expect(queuedRequestSchema.safeParse({ id, change: one }).success, JSON.stringify(one)).toBe(true);
  });

  const outcome = fc.constantFrom("done" as const, "later" as const, "ask" as const, "no" as const);
  holds("every change is told to the PC once a round, in order for each account, and leaves only when it is done or the person drops it", [fc.array(change, { maxLength: 10 }), fc.array(outcome, { minLength: 10, maxLength: 10 })], (changes, outcomes) => {
    let queue = queueOf(changes);
    const all = queue.map(({ id }) => id);
    const done = new Set<string>();
    const tried = new Set<string>();
    const stuck = new Set<string>();
    for (let entry = nextToSend(queue, tried); entry; entry = nextToSend(queue, tried)) {
      expect(tried.has(entry.id)).toBe(false);
      const about = "account" in entry.change ? entry.change.account : entry.change.action;
      expect(stuck.has(about)).toBe(false);
      tried.add(entry.id);
      const state = outcomes[tried.size % outcomes.length]!;
      const answer: QueuedOutcome = state === "done" ? { state } : state === "ask" ? { state, why: "?", now: entry.change } : { state, why: "?" };
      if (state === "done") {
        done.add(entry.id);
      } else stuck.add(about);
      queue = settled(queue, entry.id, answer);
    }
    expect(queue.map(({ id }) => id)).toEqual(all.filter((id) => !done.has(id)));
    for (const entry of queue.filter(({ state }) => state !== "waiting")) {
      const again = allowed(queue, entry.id, newId);
      expect(again.length).toBe(queue.length);
      expect(again.some(({ id }) => id === entry.id)).toBe(false);
      expect(withoutEntry(queue, entry.id).length).toBe(queue.length - 1);
    }
  });

  it("goes along with a folder that got its new name, and shows that name from the start", () => {
    let queue = queueOf([
      { action: "account.rename", account: "alice", to: "carol" },
      { action: "account.pause", account: "alice", paused: true },
      { action: "account.set", account: "alice", linked: { site: "x", account: "one" }, saw: null },
    ]);
    expect(nameShown(queue, "alice")).toBe("carol");
    queue = settled(queue, queue[0]!.id, { state: "done", folder: "carol" });
    expect(pausedNow(queue, "carol", false)).toBe(true);
    expect(linkedNow(queue, "carol")).toEqual({ site: "x", account: "one" });
    expect(queue).toHaveLength(2);
  });

  it("tells the PC of a setting what stood there before the first change, and nothing for one put back in place at once", () => {
    const settings = { settings: { concurrency: 1, defaultMedia: "all", schedule: { enabled: false } }, drive: { enabled: true, accounts: [{ folder: "alice", selected: true, summary: "" }, { folder: "bob", selected: false, summary: "" }] } } as unknown as PcSettings;
    expect(settingsChange(settings, { settings: { concurrency: 1 } })).toBeNull();
    let queue = withChange(NO_QUEUE, settingsChange(settings, { settings: { concurrency: 2 } })!, 1, newId);
    queue = withChange(queue, settingsChange(withQueuedSettings(settings, queue), { settings: { concurrency: 3, defaultMedia: "images" } })!, 2, newId);
    expect(queue.map((entry) => entry.change)).toEqual([{ action: "settings.save", patch: { concurrency: 3, defaultMedia: "images" }, saw: { concurrency: 1, defaultMedia: "all" } }]);
    expect(withQueuedSettings(settings, queue).settings).toMatchObject({ concurrency: 3, defaultMedia: "images" });
    expect(settingsChange(settings, { drive: { accounts: ["alice", "bob"] } })).toEqual({ action: "drive.save", patch: { accounts: ["alice", "bob"] }, saw: { accounts: ["alice"] } });
  });
});
