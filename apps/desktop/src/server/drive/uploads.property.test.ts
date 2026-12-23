import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { clearDriveCache } from "@/server/drive/cache";
import { listDriveAccountFiles } from "@/server/drive/catalog";
import { applyDriveSettings } from "@/server/drive/commands";
import { stopDriveEngine } from "@/server/drive/engine";
import { createDriveKey, getDriveKeyStatus, markDriveKeySaved } from "@/server/drive/keys";
import { saveDriveEncryption, saveDriveSettings } from "@/server/drive/settings";
import { moveAccountFolder } from "@/server/library";
import { bytesOf, clearDriveSingletons, connect, media, openDriveBox, sync, uploadsStarted } from "@/test/fake-drive";
import { put, until } from "@/test/kit";

const MB = 1024 * 1024;
const FOLDER = "application/vnd.google-apps.folder";
const CHOSEN = ["acct_one", "acct_two"];

const aFile = fc.record({
  account: fc.constantFrom(...CHOSEN, "acct_not_chosen"),
  folder: fc.constantFrom("Image", "Image/2025", "Image/2026", "Video"),
  id: fc.integer({ min: 100, max: 130 }),
  // The last four are never a finished photo or video.
  name: fc.constantFrom("_1.jpg", "_2.jpg", "_1.mp4", "_1.jpg.part", "_1.jpg.json", ".sqlite3", ".sqlite3-wal"),
  // Drive takes up to 5 MB in one request, and a session's bytes in chunks of 8 MB.
  size: fc.oneof({ weight: 9, arbitrary: fc.integer({ min: 1, max: 3000 }) }, { weight: 1, arbitrary: fc.constantFrom(5 * MB, 5 * MB + 1, 9 * MB) }),
});
type AFile = typeof aFile extends fc.Arbitrary<infer T> ? T : never;
const some = (count: number, name: "_1.jpg" | "_1.mp4", size: number): AFile[] =>
  Array.from({ length: count }, (_, n) => ({ account: CHOSEN[0]!, folder: n % 2 ? "Image/2025" : "Video", id: 100 + n, name, size: size + n }));
const pathOf = (file: AFile) => `${file.folder}/${file.id}${file.name}`;
const isMedia = (file: AFile) => /\.(jpg|mp4)$/.test(file.name);
/** Bytes that differ from file to file and from place to place. */
function bytesFor(file: AFile): Buffer {
  const data = Buffer.alloc(file.size, `${file.account}/${pathOf(file)}#`);
  for (let at = 0; at + 4 <= file.size; at += 4096) data.writeUInt32BE(at, at);
  return data;
}

const trouble = fc.oneof(
  fc.record({ is: fc.constant("too many requests" as const), after: fc.nat(6) }),
  fc.record({ is: fc.constant("Drive full" as const) }),
  fc.record({ is: fc.constant("a file refused" as const), id: fc.integer({ min: 100, max: 130 }) }),
  fc.record({ is: fc.constant("a chunk refused" as const) }),
  fc.record({ is: fc.constant("sign-in token changed" as const) }),
  fc.record({ is: fc.constant("sync turned off" as const), after: fc.nat(6) }),
  fc.record({ is: fc.constant("paused" as const), after: fc.nat(6) }),
  fc.record({ is: fc.constant("app started again" as const) }),
  fc.record({ is: fc.constant("sessions forgotten by Google" as const) }),
  fc.record({ is: fc.constant("another file" as const), file: aFile }),
  fc.record({ is: fc.constant("account renamed" as const), account: fc.constantFrom(...CHOSEN) }),
  fc.record({ is: fc.constant("folder removed on Drive" as const), account: fc.constantFrom(...CHOSEN) }),
  fc.record({ is: fc.constant("encryption turned on" as const) }),
);
type Trouble = typeof trouble extends fc.Arbitrary<infer T> ? T : never;

type Example = [boolean, number, AFile[], Trouble[]];
const examples: Example[] = [
  [true, 8, [...some(4, "_1.mp4", 9 * MB), ...some(6, "_1.jpg", 500)], [{ is: "a chunk refused" }, { is: "app started again" }]],
  [false, 8, some(3, "_1.mp4", 9 * MB), [{ is: "a chunk refused" }, { is: "sessions forgotten by Google" }]],
  [false, 4, some(20, "_1.jpg", 500), [{ is: "paused", after: 2 }, { is: "too many requests", after: 3 }]],
  ...[true, false].map((encrypted): Example => [encrypted, 4, some(3, "_1.jpg", 500), [{ is: "sync turned off", after: 9 }, { is: "account renamed", account: CHOSEN[0]! }]]),
  [false, 4, some(3, "_1.jpg", 500), [{ is: "sync turned off", after: 9 }, { is: "encryption turned on" }, { is: "another file", file: some(4, "_1.jpg", 500)[3]! }]],
];

/**
 * Two accounts are synced while Google refuses, the user pauses and the app restarts. Afterwards Drive holds what it
 * should, as a PC sees it that has nothing but Drive and the key.
 */
holds("whatever goes wrong on the way, Drive ends with each photo and video once, whole, and with nothing else", [fc.boolean(), fc.constantFrom(1, 2, 4, 8, 32), fc.uniqueArray(aFile, { minLength: 1, maxLength: 24, selector: (file) => `${file.account}/${pathOf(file)}` }), fc.array(trouble, { maxLength: 4 })], async (encrypted, atOnce, files, troubles) => {
  const { drive, ...box } = await openDriveBox();
  try {
    const here = new Map<string, AFile>();
    /** What each account's folder is called by now. */
    const called = new Map(CHOSEN.map((account) => [account, account]));
    const add = async (file: AFile) => {
      const path = `${file.account}/${pathOf(file)}`;
      if (here.has(path)) return;
      here.set(path, file);
      await put(box.media, `${called.get(file.account) ?? file.account}/${pathOf(file)}`, bytesFor(file));
    };
    for (const file of files) await add(file);
    const encrypt = async () => {
      if ((await getDriveKeyStatus()).keyId === null) await createDriveKey();
      await markDriveKeySaved();
      await saveDriveEncryption(true);
    };
    await (encrypted ? encrypt() : saveDriveEncryption(false));
    await connect(drive, CHOSEN);
    await saveDriveSettings({ uploadConcurrency: atOnce });
    // Long enough for three large files to overlap, if they were let: their sessions are written to the disk one by one.
    drive.delayMs = files.filter((file) => file.size > 5 * MB).length > 2 ? 80 : 1;

    const started = () => uploadsStarted(drive) + uploadsStarted(drive, "multipart");
    const restart = async () => {
      await stopDriveEngine();
      clearDriveSingletons();
    };
    /** Runs a pass and does something once so many files are in, or once it is over. */
    const during = async (after: number, act: () => Promise<unknown>) => {
      let over = false;
      const goal = drive.uploadCount + after;
      const pass = sync().finally(() => (over = true));
      await until(() => over || drive.uploadCount >= goal);
      await act();
      await pass;
    };
    for (const what of troubles) {
      if (what.is === "too many requests") {
        const [had, sent] = [drive.uploadCount, started()];
        drive.limitAfter = had + what.after;
        await sync();
        expect(drive.uploadCount).toBeLessThanOrEqual(drive.limitAfter);
        expect(started() - sent - (drive.uploadCount - had), "asked again after Google said no").toBeLessThanOrEqual(atOnce);
        drive.limitAfter = Infinity;
      } else if (what.is === "Drive full") {
        const had = drive.uploadCount;
        drive.storageFull = true;
        await sync();
        expect(drive.uploadCount).toBe(had);
        drive.storageFull = false;
      } else if (what.is === "a file refused") {
        for (const file of here.values()) if (file.id === what.id) drive.rejectNames.add(`${file.id}${file.name}`);
        await sync();
        drive.rejectNames.clear();
      } else if (what.is === "a chunk refused") {
        drive.failChunkAt = 8 * MB;
        await sync();
        drive.failChunkAt = null;
      } else if (what.is === "sign-in token changed") {
        drive.validToken = "not the one on file";
        await sync();
      } else if (what.is === "sync turned off") {
        await during(what.after, stopDriveEngine);
      } else if (what.is === "paused") {
        await during(what.after, () => applyDriveSettings({ paused: true }));
        const had = drive.uploadCount;
        await sync();
        expect(drive.uploadCount, "sent while paused").toBe(had);
        await saveDriveSettings({ paused: false });
      } else if (what.is === "app started again") await restart();
      else if (what.is === "sessions forgotten by Google") drive.sessions.clear();
      else if (what.is === "another file") await add(what.file);
      else if (what.is === "encryption turned on") await encrypt();
      else if (what.is === "account renamed") {
        const from = called.get(what.account)!;
        if (![...here.values()].some((file) => file.account === what.account)) continue;
        called.set(what.account, `${from}_x`);
        await moveAccountFolder(from, `${from}_x`);
      } else {
        // By the user, on Google's own site: the account's folders with all that is in them.
        const known = await listDriveAccountFiles(called.get(what.account)!);
        const parents = (id: string): string[] => (drive.nodes.get(id)?.parents ?? []).flatMap((parent) => [parent, ...parents(parent)]);
        const root = [...drive.nodes.values()].find((node) => node.name === "grabberX")?.id;
        const tops = new Set(known.flatMap(({ fileId }) => [fileId, ...parents(fileId)]).filter((id) => drive.nodes.get(id)?.parents[0] === root));
        const inside = [...drive.nodes.keys()].filter((id) => tops.has(id) || parents(id).some((parent) => tops.has(parent)));
        for (const id of inside) drive.nodes.delete(id);
      }
    }
    expect(await sync()).toMatchObject({ state: "idle", error: null });

    expect(drive.sending.most, "sent at once").toBeLessThanOrEqual(atOnce);
    expect(drive.sending.mostChunks, "large files sent at once").toBeLessThanOrEqual(2);
    expect(drive.deleteCount).toBe(0);
    const wanted = [...here.values()].filter((file) => isMedia(file) && CHOSEN.includes(file.account));
    const nodes = [...drive.nodes.values()];
    const folders = nodes.filter((node) => node.mimeType === FOLDER);
    expect(nodes.length - folders.length, "files on Drive").toBe(wanted.length);
    expect(new Set(folders.map((node) => `${node.parents[0]}/${node.name}`)).size, "folders made twice").toBe(folders.length);
    if (encrypted) {
      const told = JSON.stringify(nodes.map(({ data: _data, ...node }) => node));
      expect(told, "names told to Drive").not.toMatch(/acct_|Image|Video|\.jpg|\.mp4/);
      for (const node of nodes) expect(node.data.includes("acct_"), "contents told to Drive").toBe(false);
    }

    await restart();
    const accounts = [...called.values()];
    for (const place of [join(box.home, "drive-index.json"), ...accounts.map((account) => join(box.media, account))]) await rm(place, { recursive: true, force: true });
    await clearDriveCache();
    await sync();
    for (const [first, account] of called) {
      const mine = wanted.filter((file) => file.account === first);
      expect((await listDriveAccountFiles(account)).map((file) => file.path).sort()).toEqual(mine.map(pathOf).sort());
      for (const file of mine) expect((await bytesOf(await media(account, pathOf(file)))).equals(bytesFor(file)), pathOf(file)).toBe(true);
    }
  } finally {
    await box.remove();
  }
}, { runs: 25, timeout: 60_000, examples });
