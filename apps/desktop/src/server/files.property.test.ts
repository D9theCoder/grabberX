import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { beforeAll, describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fileSandbox, put, putArchive } from "@/test/kit";

const box = fileSandbox();
let store: typeof import("@/server/store");
beforeAll(async () => {
  process.env.GATHER_TEST_RECYCLE_DIR = join(box.home, "bin");
  store = await import("@/server/store");
});

describe("a run's log", () => {
  let turn = 0;
  holds("its end is shown in whole lines, within what was asked, and is told to be cut only when it is", [fc.array(fc.string({ unit: "grapheme", maxLength: 30 }).map((text) => text.replace(/[\r\n]/g, " ")), { maxLength: 20 }), fc.integer({ min: 0, max: 400 })], async (lines, limit) => {
    const id = `run-${(turn += 1)}`;
    const log = lines.map((line) => `${line}\n`).join("");
    if (log) await store.appendLog(id, log);
    const tail = await store.readLogTail(id, limit);
    expect(tail.totalBytes).toBe(Buffer.byteLength(log));
    expect(log.endsWith(tail.text)).toBe(true);
    expect(tail.truncated).toBe(Buffer.byteLength(log) > limit);
    if (!tail.truncated) return tail.text === log;
    expect(Buffer.byteLength(tail.text)).toBeLessThanOrEqual(limit);
    const before = log.slice(0, log.length - tail.text.length);
    // It starts where a line does, and one more line would have been too much.
    expect(before.endsWith("\n")).toBe(true);
    const line = before.slice(before.lastIndexOf("\n", before.length - 2) + 1);
    return Buffer.byteLength(line + tail.text) > limit;
  });
  holds("a run's id never names another file, or a device", [fc.oneof(fc.string({ unit: "binary" }), fc.constantFrom("con", "CON.json", "nul", "com1.x", "..", "a/../b", "a\\b", "aux"))], (id) =>
    !store.isValidRunId(id) || (/^[\w.-]+$/.test(id) && !id.includes("..") && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(id)), { runs: 500 });
});

describe("a zip of files", () => {
  let turn = 0;
  /** Reads a stored zip the way any unzipper does: from the list at its end. */
  function unzip(bytes: Buffer): Map<string, Buffer> {
    const end = bytes.length - 22;
    expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
    const files = new Map<string, Buffer>();
    let at = bytes.readUInt32LE(end + 16);
    for (let left = bytes.readUInt16LE(end + 10); left > 0; left -= 1) {
      expect(bytes.readUInt32LE(at)).toBe(0x02014b50);
      const [crc, size, nameBytes, start] = [bytes.readUInt32LE(at + 16), bytes.readUInt32LE(at + 24), bytes.readUInt16LE(at + 28), bytes.readUInt32LE(at + 42)];
      const name = bytes.subarray(at + 46, at + 46 + nameBytes).toString("utf8");
      const data = bytes.subarray(start + 30 + bytes.readUInt16LE(start + 26), start + 30 + bytes.readUInt16LE(start + 26) + size);
      expect(crc32(data)).toBe(crc);
      expect(files.has(name)).toBe(false);
      files.set(name, data);
      at += 46 + nameBytes;
    }
    expect(at).toBe(end);
    return files;
  }
  holds("holds each file whole, and no two under one name", [fc.array(fc.record({ name: fc.constantFrom("1.jpg", "1.JPG", "1_2.jpg", "写真.png", "no-end", ".hidden"), data: fc.uint8Array({ maxLength: 300 }), at: fc.date({ min: new Date("1970-01-01"), max: new Date("2200-01-01"), noInvalidDate: true }) }), { maxLength: 8 })], async (files) => {
    const { zipStream } = await import("@/server/zip");
    const dir = join(box.home, `zip-${(turn += 1)}`);
    await mkdir(dir, { recursive: true });
    const entries = await Promise.all(files.map(async ({ name, data, at }, index) => {
      await writeFile(join(dir, `${index}`), data);
      return { name, path: join(dir, `${index}`), size: data.length, mtime: at };
    }));
    const found = unzip(Buffer.from(await new Response(zipStream(entries)).arrayBuffer()));
    expect(new Set([...found.keys()].map((name) => name.toLowerCase())).size).toBe(files.length);
    expect([...found.values()].map((data) => data.toString("hex"))).toEqual(files.map(({ data }) => Buffer.from(data).toString("hex")));
  }, { runs: 40 });
});

describe("the folder of smaller copies", () => {
  let turn = 0;
  const key = fc.integer({ min: 0, max: 5 }).map((n) => `${n}`.repeat(40));
  // The user could once choose this folder, and lost every .jpg of their own in it.
  const own = fc.constantFrom("holiday.jpg", "clip.mp4", "notes.tmp.txt", "a.tmp", `${"0".repeat(39)}.jpg`, "0.mp4", ".pass");
  holds("only what grabberX made there is counted or removed, and what is kept stays", [fc.uniqueArray(own), fc.uniqueArray(fc.record({ key, ext: fc.constantFrom("avif", "mp4"), bytes: fc.integer({ min: 1, max: 50 }) }), { selector: (copy) => copy.key }), fc.subarray(["0", "1", "2", "3", "4", "5"].map((n) => n.repeat(40))), fc.nat(150), fc.boolean()], async (theirs, copies, keep, limit, everything) => {
    const { DerivativeCache } = await import("@/server/offline/cache");
    const dir = join(box.home, `copies-${(turn += 1)}`);
    await mkdir(dir, { recursive: true });
    for (const name of theirs) await writeFile(join(dir, name), name);
    await writeFile(join(dir, `${"0".repeat(40)}.avif.1.x.tmp`), "left over");
    for (const copy of copies) await writeFile(join(dir, `${copy.key}.${copy.ext}`), "x".repeat(copy.bytes));
    const cache = new DerivativeCache(() => dir);
    await cache.load();
    expect(cache.bytes).toBe(copies.reduce((sum, { bytes }) => sum + bytes, 0));
    if (everything) await cache.clear();
    else await cache.prune(limit, new Set(keep));
    const left = await readdir(dir);
    expect(left).toEqual(expect.arrayContaining(theirs));
    const kept = copies.filter((copy) => left.includes(`${copy.key}.${copy.ext}`));
    expect(left.length).toBe(theirs.length + kept.length);
    expect(cache.bytes).toBe(kept.reduce((sum, { bytes }) => sum + bytes, 0));
    if (everything) expect(kept).toEqual([]);
    else {
      expect(kept).toEqual(expect.arrayContaining(copies.filter((copy) => keep.includes(copy.key))));
      if (kept.some((copy) => !keep.includes(copy.key))) expect(cache.bytes).toBeLessThanOrEqual(limit);
    }
  }, { runs: 40 });
});

describe("deleting files from a phone", () => {
  let turn = 0;
  const path = fc.constantFrom("Image/1.jpg", "Image/2.jpg", "Video/3.mp4", "Image/gone.jpg", "../bob/1.jpg", "C:/1.jpg", "Image/1.jpg.exe");
  // One deleted on the PC moments before was reported as a failure, and kept its star.
  holds("says of each file once whether it is gone, and Undo brings back exactly those that went", [fc.array(path, { maxLength: 7 })], async (asked: readonly string[]) => {
    const folder = `acct${(turn += 1)}`;
    const there: readonly string[] = ["Image/1.jpg", "Image/2.jpg", "Video/3.mp4"];
    for (const file of there) await put(box.media, `${folder}/${file}`, file);
    await putArchive(box.media, folder, []);
    const { recycleAccountFiles, restoreAccountFiles } = await import("@/server/file-commands");
    const { deleted, failed } = await recycleAccountFiles(folder, asked);
    const wanted = [...new Set(asked)];
    expect([...deleted, ...failed].sort()).toEqual([...wanted].sort());
    expect([...deleted].sort()).toEqual(wanted.filter((file) => !file.includes(":") && !file.startsWith("..")).sort());
    const onDisk = async () => (await Promise.all(there.map((file) => readFile(join(box.media, folder, file), "utf8").catch(() => null))));
    expect(await onDisk()).toEqual(there.map((file) => (wanted.includes(file) ? null : file)));
    const back = await restoreAccountFiles(folder, deleted);
    expect([...back.restored].sort()).toEqual(wanted.filter((file) => there.includes(file)).sort());
    expect(await onDisk()).toEqual(there);
    await rm(join(box.media, folder), { recursive: true, force: true });
  }, { runs: 25 });
});
