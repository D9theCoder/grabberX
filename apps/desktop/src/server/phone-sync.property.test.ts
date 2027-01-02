import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { beforeAll, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
let sync: typeof import("@/server/phone-sync");
beforeAll(async () => {
  const [module, queue] = await Promise.all([import("@/server/phone-sync"), import("@/server/run-queue")]);
  await queue.runQueue.whenReady();
  sync = module;
});

const FILES = [
  { path: "Image/one.jpg", data: "the first picture", entry: "twitter1_0_1" },
  { path: "Video/two.mp4", data: "a longer thing: the second one", entry: "twitter2_0_1" },
];
const MTIME = 1_700_000_000_000;
let accounts = 0;

const step = fc.oneof(
  { weight: 6, arbitrary: fc.record({ do: fc.constant("send" as const), file: fc.nat(1), length: fc.integer({ min: 0, max: 40 }), off: fc.constantFrom(0, 0, 0, 0, 1, -1, 5), damaged: fc.integer({ min: 0, max: 5 }).map((n) => n === 0) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("made here" as const), file: fc.nat(1), same: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("deleted here" as const), file: fc.nat(1) }) },
);

/**
 * A phone sends two files in pieces: cut off, repeated, from the wrong place, damaged or too long, while the PC's user
 * makes and deletes files of the same names.
 */
holds("a phone's file arrives whole or not at all, never over one that is here, and never back after it was deleted", [fc.array(step, { minLength: 2, maxLength: 16 })], async (steps) => {
  const account = `acct_${++accounts}`;
  const dir = join(box.media, account);
  /** What lies at each path, how much of each file is on its way, and which entries the archive has. */
  const here = new Map<string, string>();
  const parts = new Map<string, Buffer>();
  const known = new Set<string>();

  const send = async (which: number, offset: number, body: Buffer) => {
    const { path, data, entry } = FILES[which]!;
    const sha256 = createHash("sha256").update(data).digest("hex");
    const query = new URLSearchParams({ account, path, size: String(data.length), mtime: String(MTIME), sha256, offset: String(offset), entry });
    const answer = await sync.receivePhoneFile(query, Readable.from([body]) as unknown as IncomingMessage);
    const held = parts.get(path) ?? Buffer.alloc(0);
    if (here.has(path)) {
      expect(answer.body).toEqual({ ok: true, done: true, result: here.get(path) === data ? "had" : "kept" });
      known.add(entry);
    } else if (known.has(entry)) expect(answer.body).toEqual({ ok: true, done: true, result: "deleted" });
    else if (offset !== held.length) expect(answer.body).toEqual({ ok: true, done: false, have: held.length });
    else if (offset + body.length > data.length) expect(answer.status).toBe(413);
    else {
      const now = Buffer.concat([held, body]);
      if (now.length < data.length) {
        expect(answer.body).toEqual({ ok: true, done: false, have: now.length });
        parts.set(path, now);
      } else if (now.toString() !== data) {
        expect(answer.status).toBe(422);
        parts.delete(path);
      } else {
        expect(answer.body).toEqual({ ok: true, done: true, result: "added" });
        expect((await stat(join(dir, path))).mtimeMs).toBe(MTIME);
        parts.delete(path);
        here.set(path, data);
        known.add(entry);
      }
    }
    return answer;
  };
  const checkDisk = async () => {
    const files = (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isFile() && /\.(jpg|mp4)$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll("\\", "/"));
    expect(files.sort()).toEqual([...here.keys()].sort());
    for (const [path, data] of here) expect(await readFile(join(dir, path), "utf8")).toBe(data);
    if (known.size === 0) return;
    const db = new DatabaseSync(join(dir, "archive.sqlite3"), { readOnly: true });
    const entries = db.prepare("SELECT entry FROM archive ORDER BY entry").all().map((row) => row.entry);
    db.close();
    expect(entries).toEqual([...known].sort());
  };

  for (const what of steps) {
    const { path, data } = FILES[what.file]!;
    if (what.do === "send") {
      const offset = Math.max(0, (parts.get(path)?.length ?? 0) + what.off);
      const body = Buffer.from(`${data} and more than it has`).subarray(offset, offset + what.length);
      if (what.damaged && body.length > 0) body[0]! ^= 1;
      await send(what.file, offset, body);
    } else if (what.do === "made here") {
      here.set(path, what.same ? data : "mine!");
      await put(dir, path, here.get(path)!);
    } else if (here.delete(path)) await rm(join(dir, path));
    await checkDisk();
  }

  // Whatever happened, a phone that goes on from where it is told gets there.
  for (const [which, { data }] of FILES.entries()) {
    let offset = 0;
    let done = false;
    for (let tries = 0; !done && tries < 12; tries += 1) {
      const { body } = await send(which, offset, Buffer.from(data).subarray(offset, offset + 9));
      if (body.ok && body.done) done = true;
      else offset = body.ok ? body.have : 0;
    }
    expect(done, "never finished").toBe(true);
  }
  await checkDisk();
}, { runs: 60, timeout: 60_000 });

holds("a file the PC refuses leaves no account and no working folder behind", [fc.constantFrom("bad path", "full", "too long", "damaged")], async (why) => {
  const account = `refused_${++accounts}`;
  const data = Buffer.from("a picture");
  const space = vi.spyOn(await import("@/server/disk-space"), "freeGB").mockResolvedValue(why === "full" ? 0 : 1000);
  try {
    const query = new URLSearchParams({ account, path: why === "bad path" ? "../up.jpg" : "Image/1.jpg", size: String(data.length), mtime: String(MTIME), sha256: createHash("sha256").update(why === "damaged" ? "another" : data).digest("hex"), offset: "0" });
    const answer = await sync.receivePhoneFile(query, Readable.from([why === "too long" ? Buffer.alloc(99) : data]) as unknown as IncomingMessage);
    expect(answer.status).toBe({ "bad path": 400, full: 507, "too long": 413, damaged: 422 }[why]);
    expect(await readdir(box.media)).not.toContain(account);
  } finally {
    space.mockRestore();
  }
  const query = new URLSearchParams({ account, path: "Image/1.jpg", size: String(data.length), mtime: String(MTIME), sha256: createHash("sha256").update(data).digest("hex"), offset: "0" });
  expect((await sync.receivePhoneFile(query, Readable.from([data]) as unknown as IncomingMessage)).body).toMatchObject({ result: "added" });
  expect((await readdir(join(box.media, account))).filter((name) => name.startsWith("."))).toEqual([]);
}, { runs: 8 });
