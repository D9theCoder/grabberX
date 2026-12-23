/** The phone's own rules, each for any list, any order of events and any size of screen. */
import { afterEach, describe, expect, vi } from "vitest";
import { accountSections, NO_WEBSITE } from "@grabberx/shared/gallery/sections";
import { PHONE_ACT_BODY_BYTES, PHONE_DELETE_BATCH } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineIndexFile, OfflineIndexResponse } from "@grabberx/shared/lib/offline";
import { galleryItems } from "@grabberx/shared/testing/arbitraries";
import { fc, holds } from "@grabberx/shared/testing/property";
import { ApiError, deleteBatches } from "./api";
import { accountView } from "./library";
import { cardAt, cardLayouts, cardOpening, cardsInSight, coverSpot, heldCardOffset, maxCardOffset } from "./card-grid";
import { thumbsAhead } from "./drive-ahead";
import { applyDriveChanges } from "./drive-files";
import { localFileName } from "./file-name";
import { gridOffsetOf, heldOffset, listOffsetOf, maxOffset, morphScene, pinnedOffset, reflowScene, rowAt, rowsInSight, shapeOf, snapLevel, spotOf } from "./grid-geometry";
import type { GridFrame, GridShape } from "./grid-geometry";
import { DEFAULT_KEEP, keepAccount, keepChoice, keepPlan, keptBy, openedAfterStop, parseKeep, PendingSplits, pinFiles, renamedKeep, splitKeep } from "./keep";
import type { KeepPrefs } from "./keep";
import { applyIndex, changesSince, parseListing, serializeChanges, serializeListing, withChanges, withFavorites, withoutFiles } from "./listing";
import type { Listing } from "./listing";
import { onScreenCopy } from "./on-screen-copy";
import type { OnScreenCopy } from "./on-screen-copy";
import { NO_PENDING, parsePendingFavorites, queueFavorites, sendFavorites, withoutEntries, withPendingFavorites } from "./pending-favorites";
import type { PendingFavorites } from "./pending-favorites";
import { EMPTY_QUEUE, failed, MOST_TRIES, MOST_WAITING, parseQueue, withJob } from "./phone-copies";
import { mergeRuns } from "./phone-runs";
import { beginSweep, sweepTo } from "./selection";
import { copyOfFile, losersTo, parseCopies, pcKeepWanted, phoneCopyId, phoneCopyWanted, stepsAside, stillHeld, withCopy, withPlayed } from "./smooth-copies";
import type { CachedCopy, CopyWinner } from "./smooth-copies";
import { clearableRuns, settleCleared } from "./cleared-runs";
import { within } from "./start";

const MB = 1024 * 1024;
const ACCOUNTS = ["alice", "Bob", "carol"] as const;
const account = fc.constantFrom(...ACCOUNTS);

const indexFile = fc
  .record({ account, folder: fc.constantFrom("", "Image", "Image/2025", "Video"), n: fc.nat(12), video: fc.boolean(), size: fc.integer({ min: 1, max: 5 * MB }), mtime: fc.nat(2e12), wide: fc.option(fc.integer({ min: 1, max: 4096 }), { nil: undefined }), long: fc.option(fc.integer({ min: 1, max: 900 }), { nil: undefined }), odd: fc.boolean() })
  .map(({ n, video, wide, long, odd, ...rest }): OfflineIndexFile => {
    const filename = `${n}_1.${video ? "mp4" : "jpg"}`;
    return {
      id: `${rest.account}/${rest.folder ? `${rest.folder}/` : ""}${filename}`,
      ...rest,
      filename,
      kind: video ? "video" : "image",
      v: odd ? "another-v" : `${rest.size.toString(16)}-${rest.mtime.toString(16)}`,
      ...(wide === undefined ? {} : { width: wide, height: wide + 1 }),
      ...(video && long !== undefined ? { duration: long } : {}),
    };
  });
const indexFiles = fc.uniqueArray(indexFile, { selector: ({ id }) => id, maxLength: 30, size: "max" });
const listingOf = (files: OfflineIndexFile[], version = "v1"): Listing => ({
  version,
  fetchedAt: 5,
  accounts: ACCOUNTS.map((folder) => {
    const own = files.filter((file) => file.account === folder);
    const videos = own.filter(({ kind }) => kind === "video").length;
    return { folder, site: "x" as const, layout: "byType" as const, imageCount: own.length - videos, videoCount: videos, totalBytes: own.reduce((sum, { size }) => sum + size, 0), favorites: ["1"] };
  }),
  files,
});
describe("the websites in Singles", () => {
  const site = fc.constantFrom("a.example", "b.example", "");
  holds("the album has a section for each, also away from the PC, and an older PC's list looks as any other album", [indexFiles, fc.array(site, { minLength: 30, maxLength: 30 }), fc.boolean()], (all, sites, grouped) => {
    const files = all.map((file) => ({ ...file, account: "Singles", id: file.id.replace(/^[^/]+/, "Singles") })).filter((file, at, list) => list.findIndex(({ id }) => id === file.id) === at);
    const pathOf = (file: OfflineIndexFile) => file.id.slice("Singles/".length);
    // Every third file is one the PC knows no link of.
    const websites = Object.fromEntries([["Video/deleted.mp4", "gone.example"], ...files.flatMap((file, at) => (at % 3 === 2 ? [] : [[pathOf(file), sites[at]!]]))]);
    const listing = (known?: Record<string, string>): Listing => ({ version: "v", fetchedAt: 1, files, accounts: [{ folder: "Singles", layout: "byType", imageCount: 0, videoCount: 0, totalBytes: 0, ...(known ? { websites: known } : {}) }] });
    // Written to the phone and read back, as Offline has it.
    const view = accountView(parseListing(serializeListing(listing(websites)))!, "Singles", { grouped });
    expect([...view.source.keys()].sort()).toEqual(files.map(({ id }) => id).sort());
    const without = accountView(listing(), "Singles", { grouped });
    if (!files.some((file) => websites[pathOf(file)])) {
      expect(view.sections).toEqual(without.sections);
      return;
    }
    expect(view.sections.map(({ title }) => title)).toEqual([
      ...[...new Set(files.flatMap((file) => websites[pathOf(file)] || []))].sort(),
      ...(files.some((file) => !websites[pathOf(file)]) ? [NO_WEBSITE] : []),
    ]);
    for (const { title, tiles } of view.sections) for (const { post } of tiles) for (const { path } of post.items) expect(websites[path] || NO_WEBSITE).toBe(title);
    expect(without.sections.every(({ month }) => month !== undefined)).toBe(true);
  });
});

const byId = (files: readonly OfflineIndexFile[]) => Object.fromEntries(files.map((file) => [file.id, file]));

afterEach(() => void vi.useRealTimers());

describe("the library on the phone", () => {
  holds("reads back from the disk as it was", [indexFiles], (files) => {
    expect(parseListing(serializeListing(listingOf(files)))).toEqual(listingOf(files));
  });
  holds("is the same whole or as the last whole one with its changes, and damage only makes it older", [indexFiles, indexFiles, fc.nat()], (before, after, at) => {
    const base = listingOf(before);
    const kept = byId(before);
    // What didn't change is the same object, as every change of a list leaves it.
    const next = listingOf(after.map((file) => (JSON.stringify(kept[file.id]) === JSON.stringify(file) ? kept[file.id]! : file)), "v2");
    const text = serializeChanges(base, next, changesSince(base, next)!);
    const read = withChanges(base, text);
    expect(byId(read.files)).toEqual(byId(next.files));
    expect([read.version, read.files.length]).toEqual(["v2", next.files.length]);
    expect(withChanges(base, text.slice(0, at % text.length))).toBe(base);
    expect(withChanges({ ...base, fetchedAt: 6 }, text).version).toBe("v1");
  });
  holds("after the PC's changes it is the PC's list, or it asks for the whole one", [indexFiles, indexFiles, fc.boolean()], (before, after, lost) => {
    const was = byId(before);
    const is = byId(after);
    const response = { ok: true, enabled: false, version: "v2", incremental: true, accounts: listingOf(after).accounts, files: after.filter((file) => was[file.id] !== file), removed: before.filter(({ id }) => !is[id]).map(({ id }) => id), totalFiles: after.length } as unknown as OfflineIndexResponse;
    // An answer that belongs to another list than the phone has.
    const held = lost ? before.slice(1) : before;
    const next = applyIndex(listingOf(held), response, 9);
    if (next) expect(byId(next.files)).toEqual(is);
    else expect(lost).toBe(true);
    expect(applyIndex(null, response, 9)).toBeNull();
  });
  holds("counts what is left of each account after a delete", [indexFiles, fc.func(fc.boolean())], (files, gone) => {
    const ids = new Set(files.filter(({ id }) => gone(id)).map(({ id }) => id));
    const left = files.filter(({ id }) => !ids.has(id));
    expect(withoutFiles(listingOf(files), ids)).toEqual(listingOf(left));
  });
  holds("a delete is split into requests the PC takes, with every file once and in order", [fc.string({ minLength: 1, maxLength: 64 }), fc.array(fc.string({ unit: "grapheme", minLength: 1, maxLength: 250 }), { maxLength: 1400, size: "max" })], (folder, paths) => {
    const batches = deleteBatches(folder, paths);
    expect(batches.flat()).toEqual(paths);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(PHONE_DELETE_BATCH);
      expect(new TextEncoder().encode(JSON.stringify({ action: "files.restore", account: folder, paths: batch })).length).toBeLessThanOrEqual(PHONE_ACT_BODY_BYTES);
    }
  }, { runs: 40 });
  holds("a name from the PC can't leave the phone's own folder", [fc.array(fc.constantFrom("..", ".", "/", "\\", "a", "\0", " ", "\n", "b.jpg")).map((parts) => parts.join(""))], (name) => {
    const safe = localFileName(name);
    return safe !== "" && safe !== "." && safe !== ".." && !/[\\/\0]/.test(safe);
  }, { runs: 500 });
});

describe("what is kept on the phone", () => {
  const prefs = (files: readonly OfflineIndexFile[]): fc.Arbitrary<KeepPrefs> =>
    fc.record({ pinned: fc.array(fc.nat()), opened: fc.array(fc.nat()), rules: fc.subarray([...ACCOUNTS]), newest: fc.option(fc.integer({ min: 1, max: 4 })), media: fc.constantFrom("both" as const, "images" as const, "videos" as const), favorites: fc.boolean(), limit: fc.nat(20) }).map(({ pinned, opened, rules, newest, media, favorites, limit }) => {
      const pick = (at: number[]) => Object.fromEntries(at.flatMap((index, time) => (files.length === 0 ? [] : [[files[index % files.length]!.id, time]])));
      return { ...DEFAULT_KEEP, pinned: pick(pinned), opened: pick(opened), accounts: Object.fromEntries(rules.map((name) => [name, { media, newest }])), favorites, openedLimitMB: limit };
    });
  const kept = indexFiles.chain((files) => fc.tuple(fc.constant(files), prefs(files)));
  const isFavorite = ({ id }: { id: string }) => /\/[02468]_/.test(id);

  holds("each file once, all that was asked for, and opened ones only within their limit", [kept], ([files, choice]) => {
    const { wanted, letGo } = keepPlan(files, choice, isFavorite);
    const reasons = new Map(wanted.map(({ file, reason }) => [file.id, reason]));
    expect(reasons.size).toBe(wanted.length);
    for (const id of Object.keys(choice.pinned)) expect(reasons.get(id)).toBe("pinned");
    for (const file of files) {
      if (choice.favorites && isFavorite(file)) expect(reasons.has(file.id)).toBe(true);
      if (keptBy(choice, file, isFavorite)) expect(reasons.has(file.id)).toBe(true);
    }
    const opened = wanted.filter(({ reason }) => reason === "opened").reduce((sum, { file }) => sum + file.size, 0);
    expect(opened).toBeLessThanOrEqual(choice.openedLimitMB * MB);
    for (const id of letGo) expect(reasons.has(id)).toBe(false);
    for (const [folder, rule] of Object.entries(choice.accounts)) {
      if (rule.newest !== null) expect(wanted.filter(({ file, reason }) => reason === "account" && file.account === folder).length).toBeLessThanOrEqual(rule.newest);
    }
  }, { runs: 300 });
  holds("the order the list comes in makes no difference", [kept, fc.nat()], ([files, choice], turn) => {
    const turned = [...files.slice(turn % (files.length + 1)), ...files.slice(0, turn % (files.length + 1))];
    expect(keepPlan(turned, choice, isFavorite)).toEqual(keepPlan(files, choice, isFavorite));
  });
  // A favorite kept by hand as well stayed on the phone after its star was taken off.
  holds("a file that is kept anyway is never kept by hand on top", [kept], ([files, choice]) => {
    const { toKeep, byHand } = keepChoice(files, choice.pinned, (file) => keptBy(choice, file, isFavorite) !== null);
    for (const file of toKeep) expect(keptBy(choice, file, isFavorite)).toBeNull();
    expect(byHand.map(({ id }) => id).sort()).toEqual(Object.keys(choice.pinned).sort());
    const let_ = pinFiles(choice, byHand, false, 1);
    expect(let_.pinned).toEqual({});
  });
  holds("stopping keeps only opened files, within their limit", [kept], ([files, choice]) => {
    const spared = openedAfterStop(files, choice);
    const bytes = files.filter(({ id }) => spared.has(id)).reduce((sum, { size }) => sum + size, 0);
    return [...spared].every((id) => id in choice.opened) && bytes <= choice.openedLimitMB * MB;
  });
  holds("a rename takes it along and a rename back brings it back", [kept], ([, choice]) => {
    const there = renamedKeep(choice, "alice", "dave");
    expect(Object.keys(there.pinned).some((id) => id.startsWith("alice/"))).toBe(false);
    expect(renamedKeep(there, "dave", "alice")).toEqual(choice);
  });
  holds("what was saved reads back the same, and anything at all reads as something", [kept, fc.jsonValue()], ([, choice], junk) => {
    expect(parseKeep(JSON.parse(JSON.stringify(choice)))).toEqual(choice);
    const read = parseKeep(junk);
    return parseKeep(read) !== null && read.workers >= 1;
  });

  // A list read in the background meanwhile made the phone skip the move, so files lost that they were kept by hand.
  holds("a split album takes along what is kept, whichever list shows it first", [indexFiles, fc.array(fc.record({ asked: fc.boolean(), shows: fc.nat(2) }), { maxLength: 6 })], (files, reads) => {
    const mine = files.filter(({ account: folder }) => folder === "alice");
    const goes = mine.filter((_, index) => index % 2 === 0);
    const moved = (count: number) => files.map((file) => (goes.slice(0, count).includes(file) ? { ...file, account: "alice_ig", id: file.id.replace("alice/", "alice_ig/") } : file));
    const splits = new PendingSplits();
    const before = splits.asking();
    splits.add({ from: "alice", folders: ["alice_ig"] });
    let choice = pinFiles(DEFAULT_KEEP, mine, true, 7);
    const arrive = (list: readonly OfflineIndexFile[], asked: ReturnType<PendingSplits["asking"]>) => {
      for (const { split, moves } of splits.arrived(list, asked)) choice = splitKeep(choice, split.from, new Map(moves.map(({ file, oldId }) => [oldId, file.id])), split.folders);
    };
    // Lists asked for before the split was done show none of it, a part, or all of it; the last was asked for after.
    for (const { shows } of reads) arrive(moved([0, Math.floor(goes.length / 2), goes.length][shows]!), before);
    arrive(moved(goes.length), splits.asking());
    expect(Object.keys(choice.pinned).sort()).toEqual(moved(goes.length).filter(({ account: folder }) => folder.startsWith("alice")).map(({ id }) => id).sort());
    expect(splits.asking()).toEqual([]);
  });
  holds("an account has one rule, whatever the case of its name", [fc.array(fc.constantFrom("Alice", "alice", "ALICE"), { minLength: 1 })], (names) => {
    const choice = names.reduce((current, name) => keepAccount(current, name, { media: "both", newest: null }), DEFAULT_KEEP);
    return Object.keys(choice.accounts).length === 1 && Object.keys(keepAccount(choice, "aLiCe", null).accounts).length === 0;
  });
});

describe("favorites pressed away from the PC", () => {
  const press = fc.record({ account, key: fc.constantFrom("1", "2", "3"), on: fc.boolean() });
  const event = fc.oneof({ weight: 4, arbitrary: press.map((pressed) => ({ pressed })) }, { weight: 2, arbitrary: fc.record({ fails: fc.constantFrom("no", "away", "half"), meanwhile: fc.option(press) }) });

  holds("reach it as they were pressed last, however often sending fails", [fc.array(event, { maxLength: 25 })], async (events) => {
    const pc = new Map<string, boolean>();
    const last = new Map<string, boolean>();
    let pending: PendingFavorites = NO_PENDING;
    let clock = 0;
    const note = ({ account: folder, key, on }: { account: string; key: string; on: boolean }) => {
      pending = parsePendingFavorites(JSON.stringify(queueFavorites(pending, folder, [key], on, ++clock)));
      last.set(`${folder}/${key}`, on);
    };
    const send = async (fails: string, meanwhile: Parameters<typeof note>[0] | null) => {
      const sent = pending;
      const { saved, refused } = await sendFavorites(sent, async (folder, keys, on, onSaved) => {
        if (fails === "away") throw new ApiError("unreachable", "away");
        const took = fails === "half" ? keys.slice(0, 1) : keys;
        for (const key of took) pc.set(`${folder}/${key}`, on);
        onSaved(took);
        if (fails === "half") throw new ApiError("unreachable", "away");
      });
      expect(refused).toEqual([]);
      pending = withoutEntries(sent, saved);
      if (meanwhile) note(meanwhile);
    };
    for (const entry of events) {
      if ("pressed" in entry) note(entry.pressed);
      else await send(entry.fails, entry.meanwhile);
      const shown = withPendingFavorites({ ...listingOf([]), accounts: listingOf([]).accounts.map((each) => ({ ...each, favorites: [...pc].filter(([id, on]) => on && id.startsWith(`${each.folder}/`)).map(([id]) => id.slice(each.folder.length + 1)) })) }, pending);
      for (const [id, on] of last) {
        const [folder, key] = id.split("/") as [string, string];
        expect(shown.accounts.find((each) => each.folder === folder)!.favorites!.includes(key)).toBe(on);
      }
    }
    await send("no", null);
    expect(pending).toEqual([]);
    expect(Object.fromEntries(pc)).toEqual(Object.fromEntries(last));
  }, { runs: 200 });
  holds("only the pressed posts change in the list", [account, fc.subarray(["1", "2", "3"]), fc.boolean()], (folder, keys, on) => {
    const after = withFavorites(listingOf([]), folder, keys, on);
    for (const each of after.accounts) expect([...each.favorites!].sort()).toEqual(each.folder !== folder ? ["1"] : on ? [...new Set(["1", ...keys])].sort() : keys.includes("1") ? [] : ["1"]);
  });
});

describe("smooth copies of a video", () => {
  const file = { account: "Alice", folder: "Video", filename: "1.mp4", v: "v1" };
  const name = { account: "Alice", path: "Video/1.mp4", version: "v1" };
  const copy = (id: string, played: boolean, addedAt: number): CachedCopy => ({ id, ...name, madeWith: "svpflow", bytes: 1, addedAt, ...(played ? { played: true as const } : {}) });
  const phone = phoneCopyId(name);
  /** Every way three copies of one video can be there: this phone's own and two of the PC's. */
  const states: CachedCopy[][] = [];
  for (const own of ["no", "played", "kept"]) for (const first of ["no", "played", "kept"]) for (const second of ["no", "played", "kept"]) for (const newer of [1, 3]) {
    states.push([[phone, own, 2], ["pc-a", first, newer], ["pc-b", second, 4 - newer]].flatMap(([id, how, at]) => (how === "no" ? [] : [copy(id as string, how === "played", at as number)])));
  }
  const winners: CopyWinner[] = ["pc", "phone", "newest"];

  // All 54 states and 3 choices are tried, so this is a proof and not a sample.
  holds("none kept on purpose is ever removed, a wanted one stays, and it settles", [fc.constant(null)], () => {
    for (const copies of states) for (const winner of winners) {
      const purpose = copies.filter((each) => !each.played);
      const shown = copyOfFile(copies, file, winner);
      expect(shown === null).toBe(copies.length === 0);
      if (purpose.length > 0) expect(shown!.played).toBeUndefined();
      for (const each of copies) for (const gone of losersTo(copies, each, winner)) expect(purpose.some(({ id }) => id === gone)).toBe(false);

      const add = (id: string, wanted: boolean) => {
        const next = wanted ? withPlayed(copies, copy(id, true, 9)) : copies;
        if (!wanted || next === copies) return;
        const losers = losersTo(next, next[0]!, winner);
        // One that is made only to go again would be made for ever.
        expect(losers).not.toContain(id);
        const left = next.filter((each) => !losers.includes(each.id));
        expect(left.map((each) => each.id)).toEqual([id]);
        expect(phoneCopyWanted(left, name, winner) && id === phone).toBe(false);
        expect(stepsAside(copyOfFile(left, file, winner), winner, { pc: true, phone: true })).toBe(false || (winner !== "newest" && (winner === "phone") !== (id === phone)));
      };
      add(phone, phoneCopyWanted(copies, name, winner));
      add("pc-c", pcKeepWanted(copies, name, "pc-c", winner));
      // Whoever a copy steps aside for may keep its own, or the video is smoothed anew for ever.
      if (stepsAside(shown, winner, { pc: true, phone: true })) expect(winner === "pc" ? pcKeepWanted(copies, name, "pc-c", winner) : phoneCopyWanted(copies, name, winner)).toBe(true);
      expect(stepsAside(shown, winner, { pc: false, phone: false })).toBe(false);
    }
  }, { runs: 1 });
  holds("what is written down of them follows what is there", [fc.array(fc.record({ id: fc.constantFrom("a", "b", "c", "d"), purpose: fc.boolean() }), { maxLength: 12 }), fc.subarray(["a", "b", "c", "d"]), fc.subarray(["a", "b", "c", "d"])], (added, pinned, played) => {
    let copies: readonly CachedCopy[] = [];
    const purpose = new Set<string>();
    for (const each of added) {
      copies = each.purpose ? withCopy(copies, copy(each.id, false, 1)) : withPlayed(copies, copy(each.id, true, 1));
      if (each.purpose) purpose.add(each.id);
    }
    expect(new Set(copies.map(({ id }) => id)).size).toBe(copies.length);
    for (const { id, played: by } of copies) expect(!by).toBe(purpose.has(id));
    expect(parseCopies(JSON.stringify(copies))).toEqual(copies);
    for (const left of stillHeld(copies, pinned, played)) expect(left.played ? played.includes(left.id) && !pinned.includes(left.id) : pinned.includes(left.id)).toBe(true);
  });
  holds("a video that keeps failing is given up on, and the line stays short", [fc.array(fc.record({ id: fc.nat(150), fails: fc.boolean() }), { maxLength: 200 })], (events) => {
    let queue = EMPTY_QUEUE;
    const failures = new Map<string, number>();
    for (const { id: n, fails } of events) {
      const id = `phone|${n}`;
      if (!fails) queue = withJob(queue, { id, file: { id: `a/${n}`, account: "a", folder: "", filename: `${n}`, v: "1", size: 1 }, addedAt: 1, tries: 0 });
      else if (queue.jobs.some((job) => job.id === id)) {
        failures.set(id, (failures.get(id) ?? 0) + 1);
        queue = failed(queue, id, "s");
      }
    }
    expect(queue.jobs.length).toBeLessThanOrEqual(MOST_WAITING);
    expect(new Set(queue.jobs.map(({ id }) => id)).size).toBe(queue.jobs.length);
    for (const job of queue.jobs) expect(job.tries).toBeLessThan(MOST_TRIES);
    expect(parseQueue(JSON.stringify(queue))).toEqual(queue);
  });

  // A video opened for the first time jumped back to its start when its copy turned up while it played.
  holds("a video on screen changes its source only when it must", [fc.array(fc.record({ key: fc.constantFrom("k1", "k1", "k1", "k2"), copy: fc.constantFrom(null, "a", "b"), gone: fc.boolean() }), { minLength: 1 })], (looks) => {
    let held: OnScreenCopy | null = null;
    for (const { key, copy: now, gone } of looks) {
      const next = onScreenCopy(held, key, now, () => gone);
      if (held && held.key === key && next.copy !== held.copy) expect(held.copy !== null && (now === null || gone)).toBe(true);
      if (!held || held.key !== key) expect(next.copy).toBe(now);
      held = next;
    }
  });
});

describe("the grid", () => {
  const WIDTH = 400;
  const LEVELS = [2, 3, 5] as const;
  const frame: GridFrame = { header: 120, height: 700, bottom: 90 };
  const sectionsOf = (items: ReturnType<typeof galleryItems> extends fc.Arbitrary<infer T> ? T : never) => accountSections({ account: "a", site: "x", items, filter: "all", sort: "newest", favorites: new Set(), seenAt: 0, grouped: items.length % 4 === 0 });
  const shapes = (max = 120) => galleryItems(max).map((items) => LEVELS.map((columns) => shapeOf(sectionsOf(items), columns, WIDTH)));
  const share = fc.double({ min: 0, max: 1, noNaN: true });
  const tilesOf = (shape: GridShape) => shape.rows.flatMap((row) => (row.type === "tiles" ? row.tiles : []));

  holds("the list's distance and the grid's turn into each other, whatever the list guessed", [shapes(), share, fc.integer({ min: -3000, max: 3000 })], ([shape], at, wrong) => {
    const offset = at * maxOffset(shape!, frame);
    const topOf = (row: number) => frame.header + shape!.tops[row]! + wrong;
    const list = listOffsetOf(shape!, frame.header, offset, topOf);
    if (shape!.rows.length === 0) return list === offset;
    const row = rowAt(shape!, offset - frame.header);
    return Math.abs(gridOffsetOf(shape!, frame.header, list, { row, top: topOf(row) }) - offset) < 1e-6;
  });
  holds("a pinch keeps the picture under the fingers there, and stays in the list", [shapes(), share, share, share, fc.nat(2), fc.nat(2)], (all, at, x, y, from, to) => {
    const [before, after] = [all[from]!, all[to]!];
    const offset = at * maxOffset(before, frame);
    const point = { x: x * (WIDTH - 1), y: y * frame.height };
    const next = pinnedOffset(before, after, offset, point, frame);
    expect(next).toBeGreaterThanOrEqual(0);
    expect(next).toBeLessThanOrEqual(maxOffset(after, frame));
    if (from === to && offset + point.y >= frame.header && next > 0 && next < maxOffset(after, frame)) expect(Math.abs(next - offset)).toBeLessThanOrEqual(before.size + 44);
  }, { runs: 300 });
  holds("files that come or go leave the first picture in sight where it is", [galleryItems(120), fc.func(fc.boolean()), share, fc.nat(2)], (items, leaves, at, level) => {
    const columns = LEVELS[level]!;
    const before = shapeOf(sectionsOf(items), columns, WIDTH);
    const after = shapeOf(sectionsOf(items.filter(({ path }) => !leaves(path.replace(/_\d+\..*/, "")))), columns, WIDTH);
    const offset = at * maxOffset(before, frame);
    const next = heldOffset(before, after, offset, frame);
    expect(next).toBeGreaterThanOrEqual(0);
    expect(next).toBeLessThanOrEqual(maxOffset(after, frame));
    if (offset <= frame.header || next === 0 || next === maxOffset(after, frame)) return;
    const place = (shape: GridShape, scrolled: number) => new Map(tilesOf(shape).map(({ tile, index }) => [`${tile.post.items[0]!.path}`, spotOf(shape, index)!.top - scrolled]));
    const [was, is] = [place(before, offset), place(after, next)];
    const stays = [...was].filter(([path, top]) => is.has(path) && Math.abs(is.get(path)! - top) < 1e-6);
    expect(stays.length).toBeGreaterThan(0);
  }, { runs: 200 });
  holds("a pinch and a sort draw every tile that is on screen before or after, and no more", [shapes(), share, fc.nat(2), fc.nat(2)], (all, at, one, two) => {
    const offsets = all.map((shape) => at * maxOffset(shape, frame));
    const onScreen = (level: number) => rowsInSight(all[level]!, offsets[level]!, frame).flatMap((row) => (row.type === "tiles" ? row.tiles.map(({ index }) => index) : []));
    const { tiles } = morphScene(all, offsets, frame, [one, two]);
    const paths = (indexes: number[]) => [...new Set(indexes)].map((index) => spotOf(all[0]!, index)!.tile.post.items[0]!.path).sort();
    expect(tiles.map(({ tile }) => tile.post.items[0]!.path).sort()).toEqual(paths([...onScreen(one), ...onScreen(two)]));
    // Nothing moved, so nothing is drawn over the grid.
    expect(reflowScene(all[one]!, all[one]!, offsets[one]!, offsets[one]!, frame)).toEqual({ tiles: [], months: [] });
  }, { runs: 200 });
  holds("a pinch settles on a real column count, and a small one goes back", [fc.nat(2), fc.double({ min: -0.4, max: 2.4, noNaN: true })], (start, level) => {
    const end = snapLevel(start, level, 3);
    return Number.isInteger(end) && end >= 0 && end <= 2 && (Math.abs(level - start) >= 0.25 || end === start);
  });
  holds("dragging out and back over tiles leaves the selection as it was", [shapes(40), fc.func(fc.boolean()), fc.nat(), fc.array(fc.nat(), { minLength: 1 }), fc.boolean()], ([shape], picked, start, targets, selecting) => {
    const tiles = tilesOf(shape!).map(({ tile }) => tile);
    if (tiles.length === 0) return;
    const ids = tiles.map((tile) => tile.post.items.map(({ path }) => `a/${path}`));
    const selected = new Set(ids.filter((_, index) => picked(index)).flat());
    const from = start % tiles.length;
    const sweep = beginSweep(tiles, selected, selecting, from);
    let now = new Set<string>();
    for (const target of [...targets, from]) now = sweepTo(tiles, sweep, target % tiles.length);
    const own = new Set(ids[from]);
    expect([...now].filter((id) => !own.has(id)).sort()).toEqual([...selected].filter((id) => !own.has(id)).sort());
  });
  holds("previews are fetched ahead once each, the ones on screen first, and no more than asked", [shapes(), share, fc.constantFrom(-1 as const, 1 as const), fc.integer({ min: 1, max: 60 }), fc.boolean()], ([shape], at, direction, limit, whole) => {
    const from = at * maxOffset(shape!, frame) - frame.header;
    const uris = thumbsAhead({ rows: shape!.rows, tops: shape!.tops, from, height: frame.height, direction, screens: 2, whole, limit }, (tile) => tile.post.items[0]!.path);
    const inSight = rowsInSight(shape!, from + frame.header, frame).flatMap((row) => (row.type === "tiles" ? row.tiles.map(({ tile }) => tile.post.items[0]!.path) : []));
    expect(new Set(uris).size).toBe(uris.length);
    expect(uris.length).toBeLessThanOrEqual(limit);
    const first = uris.slice(0, inSight.length);
    expect(first.every((uri) => inSight.includes(uri))).toBe(true);
  }, { runs: 200 });
});

describe("the album covers", () => {
  const width = fc.integer({ min: 280, max: 900 });
  const scale = fc.constantFrom(0.85, 1, 1.3, 2);
  const share = fc.double({ min: 0, max: 1, noNaN: true });
  const frame = { header: 160, bottom: 100, view: 760 };

  holds("the card at a cover's place is that card", [width, scale, fc.nat(2), fc.integer({ min: 1, max: 300 }), fc.nat()], (across, font, level, count, pick) => {
    const layout = cardLayouts(across, font)[level]!;
    const index = pick % count;
    const { x, y, size } = coverSpot(layout, index);
    expect(size).toBeGreaterThan(0);
    expect(x + size).toBeLessThanOrEqual(across);
    return cardAt(layout, count, x + size / 2, y + size / 2) === index;
  });
  holds("a zoom keeps the card in the list, and every cover in sight is drawn", [width, scale, fc.nat(2), fc.nat(2), fc.integer({ min: 1, max: 300 }), share, share, share], (across, font, a, b, count, at, x, y) => {
    const layouts = cardLayouts(across, font);
    const [before, after] = [layouts[a]!, layouts[b]!];
    const offset = at * maxCardOffset(before, count, frame);
    const next = heldCardOffset(before, after, count, offset, { x: x * across, y: y * frame.view }, frame);
    expect(next).toBeGreaterThanOrEqual(0);
    expect(next).toBeLessThanOrEqual(maxCardOffset(after, count, frame));
    const shown = new Set(cardsInSight([before, after], [offset, next], count, frame));
    for (const [layout, scrolled] of [[before, offset], [after, next]] as const) {
      for (let index = 0; index < count; index += 1) {
        const top = coverSpot(layout, index).y + frame.header - scrolled;
        if (top < frame.view && top + layout.height > 0) expect(shown.has(index)).toBe(true);
      }
    }
  });
  holds("a list made scrolled starts where it was", [width, fc.nat(2), fc.integer({ min: 1, max: 300 }), share], (across, level, count, at) => {
    const layout = cardLayouts(across)[level]!;
    const offset = at * maxCardOffset(layout, count, frame);
    const { index, into } = cardOpening(layout, count, offset, frame.header);
    return index % layout.columns === 0 && index < count && Math.abs(coverSpot(layout, index).y + into + frame.header - offset) < 1e-6;
  });
});

describe("the runs of the phone and the PC", () => {
  type Run = Parameters<typeof mergeRuns>[1][number];
  type Job = Parameters<typeof mergeRuns>[2][number];
  const made = fc.uniqueArray(fc.record({ at: fc.integer({ min: 1, max: 50 }), where: fc.constantFrom("pc", "phone", "both", "sending") }), { selector: ({ at }) => at, maxLength: 20 });
  holds("each is listed once, the newest first", [made], (list) => {
    const sorted = [...list].sort((a, b) => b.at - a.at);
    const run = (at: number, id: string): Run => ({ id, account: "A", status: "done", startedAt: new Date(at * 1000).toISOString(), endedAt: new Date(at * 1000 + 500).toISOString() }) as Run;
    const pc = sorted.filter(({ where }) => where !== "phone").map(({ at }) => run(at, `pc-${at}`));
    const phone = sorted.filter(({ where }) => where !== "pc").map(({ at }) => ({ ...run(at, `phone-${at}`), account: "a" }));
    const jobs = sorted.map(({ at, where }) => ({ id: `phone-${at}`, synced: where === "both" }) as unknown as Job);
    // Until the PC says what it has, all of the phone's own are there; after that, what it was sent in full is the PC's to say.
    expect(mergeRuns(undefined, phone, jobs)).toEqual(phone);
    expect(mergeRuns([], phone, jobs).map(({ id }) => id)).toEqual(sorted.filter(({ where }) => where === "phone" || where === "sending").map(({ at }) => `phone-${at}`));
    expect(mergeRuns(pc, phone, jobs).map(({ id }) => id)).toEqual(sorted.map(({ at, where }) => (where === "pc" || where === "both" ? `pc-${at}` : `phone-${at}`)));
  });
});

describe("clearing History", () => {
  const status = fc.constantFrom("queued", "running", "stopping", "done", "failed", "stopped");
  const step = fc.oneof(
    { weight: 3, arbitrary: fc.record({ do: fc.constant("run" as const), status, synced: fc.boolean() }) },
    { weight: 2, arbitrary: fc.record({ do: fc.constant("sync" as const), at: fc.nat(9) }) },
    { weight: 1, arbitrary: fc.record({ do: fc.constant("clear" as const) }) },
  );
  // The phone's own runs came back after History was cleared, and only the PC's went.
  holds("takes out every run of this phone that is over, however it ended, and forgets none the PC hasn't got in full", [fc.array(step, { maxLength: 25 })], (steps) => {
    type Job = Parameters<typeof clearableRuns>[0][number];
    let jobs: Job[] = [];
    let cleared: string[] = [];
    const settle = () => {
      const next = settleCleared(jobs, cleared);
      for (const id of next.forget) expect(jobs.find((job) => job.id === id)?.synced).toBe(true);
      jobs = jobs.filter(({ id }) => !next.forget.includes(id));
      cleared = settleCleared(jobs, next.cleared).cleared;
    };
    for (const [at, now] of steps.entries()) {
      if (now.do === "run") jobs = [{ id: `phone-${at}`, status: now.status, synced: now.synced && ["done", "failed", "stopped"].includes(now.status), folder: "a", spec: {} } as unknown as Job, ...jobs];
      else if (now.do === "sync") jobs = jobs.map((job, place) => (place === now.at && ["done", "failed", "stopped"].includes(job.status) ? { ...job, synced: true } : job));
      else {
        const before = jobs;
        cleared = [...cleared, ...clearableRuns(jobs, cleared).map(({ id }) => id)];
        settle();
        const shown = jobs.filter(({ id }) => !cleared.includes(id));
        expect(shown).toEqual(before.filter((job) => ["queued", "running", "stopping"].includes(job.status)));
        expect(before.filter((job) => !job.synced).every((job) => jobs.includes(job))).toBe(true);
      }
      settle();
    }
    // Nothing that is gone is remembered.
    expect(cleared.every((id) => jobs.some((job) => job.id === id && !job.synced))).toBe(true);
  });
});

describe("Google Drive's list", () => {
  type Item = Parameters<typeof applyDriveChanges>[0][number];
  type Change = Parameters<typeof applyDriveChanges>[1][number];
  const id: fc.Arbitrary<string> = fc.constantFrom("a", "b", "c", "d");
  holds("after its changes, in whatever parts they come, it is what the last of each says", [fc.array(id), fc.array(fc.record({ fileId: id, how: fc.constantFrom("in", "removed", "trashed"), name: fc.string({ maxLength: 3 }) })), fc.nat(20)], (start, events, cut) => {
    const items = [...new Set(start)].map((each) => ({ id: each, name: "old" }) as Item);
    const changes = events.map(({ fileId, how, name }) => ({ fileId, removed: how === "removed", ...(how === "removed" ? {} : { file: { id: fileId, name, trashed: how === "trashed" } }) }) as unknown as Change);
    const whole = applyDriveChanges(items, changes);
    expect(applyDriveChanges(applyDriveChanges(items, changes.slice(0, cut)), changes.slice(cut))).toEqual(whole);
    for (const each of ["a", "b", "c", "d"]) {
      const last = events.filter(({ fileId }) => fileId === each).at(-1);
      const there = whole.find((item) => item.id === each);
      expect(there?.name).toBe(last ? (last.how === "in" ? last.name : undefined) : start.includes(each) ? "old" : undefined);
    }
  });
});

describe("the start of the app", () => {
  // Drive or the keystore that never answered left an empty screen for good.
  holds("never waits longer than it said, and never fails", [fc.constantFrom("answers", "fails", "throws", "never"), fc.nat(5000)], async (how, takes) => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const work = () => {
      if (how === "throws") throw new Error("no");
      return new Promise<string>((done, fail) => {
        if (how !== "never") setTimeout(() => (how === "answers" ? done("real") : fail(new Error("no"))), takes);
      });
    };
    let got: string | undefined;
    void within(work, 2500, "fallback", "Drive").then((value) => (got = value));
    await vi.advanceTimersByTimeAsync(2500);
    vi.useRealTimers();
    if (takes === 2500) return got !== undefined;
    return got === (how === "answers" && takes < 2500 ? "real" : "fallback");
  });
});
