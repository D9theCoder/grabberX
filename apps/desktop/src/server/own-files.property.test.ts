import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { WORKER_PARTS_DIR } from "@grabberx/shared/lib/command";
import { expect, it, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import type { AccountSource } from "@grabberx/shared/lib/gallery";
import { addFiles } from "@grabberx/shared/lib/own-upload";
import type { OwnFile } from "@grabberx/shared/lib/own-upload";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import type { LibraryEntry } from "@grabberx/shared/lib/spec";
import { OWN_PART_BYTES, ownFileName, ownFileTime } from "@grabberx/shared/lib/own-files";
import { buildUpdateSpec, folderKey } from "@/lib/update-spec";
import { settleFolderSources } from "@/server/folder-site";
import { rememberSources } from "@/server/gallery-state";
import { updateAccountFolders } from "@/server/library-commands";
import { parseRelativePath } from "@/server/media";
import { dateInside } from "@/server/media-date";
import { forgetTrees, readTree } from "@/server/media-tree";
import { claimForPhone } from "@/server/library-commands";
import { createOwnFolder, discardOwnFolder, dropOwnFile, receiveOwnFile } from "@/server/own-files";
import { getSettings, listRuns, saveRun, saveSettings } from "@/server/store";
import { fileSandbox, jobSpec, put, putArchive, runOf } from "@/test/kit";

const box = fileSandbox();
let made = 0;
/** Each try has a folder of its own, as making the library anew would take most of the time. */
const newName = () => `own${(made += 1)}`;
const upload = () => randomBytes(16).toString("hex");

async function send(account: string, name: string, data: Buffer, { modified = Date.UTC(2024, 4, 6), cuts = [] as number[] } = {}) {
  const id = upload();
  const ends = [...new Set([...cuts.map((cut) => cut % data.length).filter((cut) => cut > 0), data.length])].sort((a, b) => a - b);
  let offset = 0;
  for (const end of ends) {
    const answer = await receiveOwnFile(new URLSearchParams({ account, name, size: String(data.length), modified: String(modified), upload: id, offset: String(offset) }), data.subarray(offset, end));
    if (!answer.ok || answer.done) return answer;
    offset = answer.have;
  }
  throw new Error("the last part did not end the file");
}

/** Runs one property case in its own empty media root so earlier cases' folders don't make every scan O(N²) on CI. */
async function inFreshLibrary<T>(run: (media: string) => Promise<T>): Promise<T> {
  const media = join(box.root, `lib-${(made += 1)}`);
  await mkdir(media, { recursive: true });
  await saveSettings({ mediaRoot: media });
  try {
    return await run(media);
  } finally {
    await saveSettings({ mediaRoot: box.media });
  }
}

async function filesIn(account: string) {
  forgetTrees();
  const { folders } = await readTree(join(box.media, account));
  return folders.flatMap(({ dir, prefix, files }) => files.map((file) => ({ path: `${prefix}${file.name}`, full: join(dir, file.name), mtimeMs: file.mtimeMs })));
}

const EXTENSION = fc.constantFrom(".jpg", ".JPEG", ".png", ".webp", ".gif", ".mp4", ".webm", ".MOV", ".m4v");
const base = fc.oneof(fc.string({ maxLength: 300 }), fc.string({ unit: "grapheme", maxLength: 80 }), fc.constantFrom("", ".", "CON", "nul.x", "20231104_153000", "123456_1", "a%20b", "C:\\x\\y", "../../up", "IMG_1", "trailing "), fc.stringMatching(/^\d{1,25}_\d{1,3}$/));

holds("an added file always gets a name the gallery shows, and none is taken for a post it isn't", [base, EXTENSION], (name, extension) => {
  const given = ownFileName(name + extension)!;
  expect(parseRelativePath(`Image/${given}`)).toHaveLength(2);
  expect(ownFileName(given)).toBe(given);
  const post = postInfoOf(given, "x");
  if (post) expect(post.id.length).toBeGreaterThanOrEqual(15);
});

holds("a file's date is the one inside it, else when it was changed, and never one no camera could have saved", [fc.option(fc.integer({ min: -1e13, max: 1e14 })), fc.integer({ min: -1e13, max: 1e14 })], (inside, modified) => {
  const now = Date.UTC(2026, 11, 23);
  const real = (time: number | null) => time !== null && time >= Date.UTC(1990, 0, 1) && time <= now + 24 * 3600_000;
  expect(ownFileTime(inside, modified, now)).toBe(real(inside) ? inside : real(modified) ? modified : now);
});

// Drawn at random no two would ever be the same file.
const content = fc.oneof(fc.uint8Array({ minLength: 1, maxLength: 600 }), fc.constantFrom(new Uint8Array([1, 2]), new Uint8Array(300).fill(7)));
holds("added files arrive whole however they were cut, once each, and never touch the archive", [fc.array(fc.record({ name: fc.constantFrom("a", "b", "20240101_120000"), extension: fc.constantFrom(".jpg", ".mp4"), data: content, cuts: fc.array(fc.nat(600), { maxLength: 3 }) }), { minLength: 1, maxLength: 5 }), fc.boolean()], async (files, ownFolder) => {
  const folder = newName();
  if (ownFolder) expect(await createOwnFolder({ folder })).toEqual({ ok: true, data: { folder } });
  else await putArchive(box.media, folder, ["twitter2120165612320411776_0_1"]);
  const archive = () => readFile(join(box.media, folder, "archive.sqlite3"), "base64");
  const before = await archive();
  for (const { name, extension, data, cuts } of files) {
    const known = (await Promise.all((await filesIn(folder)).map(({ full }) => readFile(full, "hex")))).includes(Buffer.from(data).toString("hex"));
    expect(await send(folder, name + extension, Buffer.from(data), { cuts })).toEqual({ ok: true, done: true, added: !known });
  }
  const here = await filesIn(folder);
  const bytes = await Promise.all(here.map(({ full }) => readFile(full, "hex")));
  expect(bytes.sort()).toEqual([...new Set(files.map(({ data }) => Buffer.from(data).toString("hex")))].sort());
  for (const { path, mtimeMs } of here) {
    expect(path.startsWith(path.endsWith(".mp4") ? "Video/" : "Image/")).toBe(true);
    expect(mtimeMs).toBe(Date.UTC(2024, 4, 6));
  }
  expect(await archive()).toBe(before);
  expect(await readdir(join(box.media, folder))).not.toContain(WORKER_PARTS_DIR);
}, { runs: 25 });

type Chosen = OwnFile & { data: Buffer };
/** What becomes of one request. `stop` is the person's Stop while it is on its way. */
const LUCK = ["fine", "fine", "never arrives", "answer lost", "folder busy", "half gone", "stop"] as const;
holds("over a connection that comes and goes a file is added once and whole, and Stop leaves no half of one", [
  fc.array(fc.record({ name: fc.constantFrom("a.jpg", "b.mp4"), data: content }), { minLength: 1, maxLength: 4 }),
  fc.array(fc.constantFrom(...LUCK), { maxLength: 30 }),
  fc.integer({ min: 40, max: 700 }),
], async (drawn, drawnLuck, partBytes) => {
  const folder = newName();
  await createOwnFolder({ folder });
  const files = drawn.map(({ name, data }): Chosen => ({ name, size: data.length, modified: Date.UTC(2024, 4, 6), data: Buffer.from(data) }));
  const luck = [...drawnLuck];
  let stopped = false;
  let largest = 0;
  const drops: Promise<void>[] = [];
  const result = await addFiles<Chosen>({
    partBytes,
    send: async (file, query, from, to) => {
      const now = luck.shift() ?? "fine";
      if (now === "never arrives") return null;
      if (now === "stop") stopped = true;
      if (now === "half gone") await dropOwnFile(new URLSearchParams(query));
      const release = now === "folder busy" ? claimForPhone(folder) : null;
      largest = Math.max(largest, to - from);
      const answer = await receiveOwnFile(new URLSearchParams(query), file.data.subarray(from, to));
      release?.();
      return now === "answer lost" ? null : answer;
    },
    drop: (transfer) => void drops.push(dropOwnFile(new URLSearchParams(transfer))),
    stopped: () => stopped,
    again: async () => true,
    newId: upload,
  }, folder, files, () => undefined);
  await Promise.all(drops);

  const hex = (data: Buffer) => data.toString("hex");
  const here = await Promise.all((await filesIn(folder)).map(({ full }) => readFile(full, "hex")));
  const through = result.added + result.had;
  // Stop pressed as the last file ends stops nothing.
  expect(result).toEqual({ added: here.length, had: through - here.length, failed: 0, stopped: through < files.length });
  if (!stopped) expect(through).toBe(files.length);
  expect(here.sort()).toEqual([...new Set(files.slice(0, through).map(({ data }) => hex(data)))].sort());
  expect(largest).toBeLessThanOrEqual(partBytes);
  expect(await readdir(join(box.media, folder))).not.toContain(WORKER_PARTS_DIR);
}, { runs: 60, examples: [[[{ name: "a.jpg", data: new Uint8Array(300).fill(7) }], ["fine", "answer lost"], 200]] });

const WAYS: ((name: string) => AccountSource)[] = [
  (name: string) => ({ site: "x", account: name }),
  (name: string) => ({ site: "x", account: `@${name.toUpperCase()}` }),
  (name: string) => ({ site: "x", account: `https://x.com/${name}/media` }),
  (name: string) => ({ site: "instagram", account: `https://twitter.com/${name}` }),
  (name: string) => ({ site: "url", account: `https://x.com/${name}` }),
];
holds("a new folder never takes the name of anything in the library, in whatever case", [fc.constantFrom("account", "own", "no account" as const), fc.array(fc.boolean(), { minLength: 1, maxLength: 12 })], async (there, capitals) => {
  const name = newName();
  if (there === "account") await putArchive(box.media, name, []);
  else if (there === "own") await createOwnFolder({ folder: name });
  else await put(box.media, `${name}/note.txt`);
  const recased = [...name].map((letter, at) => (capitals[at % capitals.length] ? letter.toUpperCase() : letter)).join("");
  expect(await createOwnFolder({ folder: recased })).toEqual({ ok: false, error: expect.stringContaining(`"${recased}" already exists`) });
  expect(await createOwnFolder({ folder: `${recased}_2` })).toMatchObject({ ok: true });
}, { runs: 30 });

holds("an account is linked to one folder only, however it is written", [fc.constantFrom(...WAYS), fc.constantFrom(...WAYS), fc.boolean()], async (first, second, renamed) => {
  await inFreshLibrary(async (media) => {
    const account = newName();
    const folder = renamed ? newName() : account;
    if (renamed) {
      // An account grabberX downloaded into a folder of another name.
      await putArchive(media, folder, ["twitter2120165612320411776_0_1"]);
      const way = first(account);
      await rememberSources([{ folder, source: way.site === "url" ? way : { site: "x", account } }]);
    } else expect(await createOwnFolder({ folder, linked: first(account) })).toMatchObject({ ok: true });
    const refused = await createOwnFolder({ folder: newName(), linked: second(account) });
    expect(refused).toMatchObject({ ok: false });
    expect(!refused.ok && refused.error).toContain(`"${folder}"`);
    // The same name on another site is someone else.
    expect(await createOwnFolder({ folder: newName(), linked: { site: "instagram", account } })).toMatchObject({ ok: true });
  });
}, { runs: 20 });

holds("a folder of the user's own is never updated, and a linked one reads its whole account first", [fc.boolean(), fc.boolean(), fc.boolean()], async (linked, ghost, withFile) => {
  await inFreshLibrary(async (media) => {
    const folder = newName();
    const account = `acct_${folder}`;
    // An account of that name was here once, and its history says that it was up to date.
    if (ghost) await saveRun({ ...runOf(`2026-01-01T00-00-00_${folder}`, jobSpec({ account: folder, folder }), { status: "done" }), startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z" });
    expect(await createOwnFolder({ folder, ...(linked ? { linked: { site: "x", account } } : {}) })).toMatchObject({ ok: true });
    if (withFile) await send(folder, "2120165612320411776_1.jpg", Buffer.from(folder));
    const runs = await listRuns(1000);
    const from = (await settleFolderSources(media, [folder], runs)).get(folderKey(folder));
    const built = buildUpdateSpec(folder, { folder, layout: "byType" } as LibraryEntry, runs, await getSettings(), { from, archiveTip: undefined });
    if (!linked) {
      expect(built).toEqual({ ok: false, error: `${folder} holds only your own files, so there is nothing to update.` });
      return;
    }
    if (!built.ok) throw new Error(built.error);
    const { site, account: whose, folder: where, advanced } = built.data.spec;
    expect({ site, whose, where }).toEqual({ site: "x", whose: account, where: folder });
    expect([advanced.abortAfterSkipped, advanced.sincePostId, advanced.sinceTime]).toEqual([undefined, undefined, undefined]);
  });
}, { runs: 16 });

it("Update all passes over the user's own folders without a word", async () => {
  const media = join(box.root, "alone");
  await put(media, "keep.txt");
  await saveSettings({ mediaRoot: media });
  try {
    expect(await createOwnFolder({ folder: "holiday" })).toMatchObject({ ok: true });
    expect(await updateAccountFolders(undefined)).toEqual({ ok: true, data: { started: 0, skipped: [], assumed: [] } });
  } finally {
    await saveSettings({ mediaRoot: box.media });
  }
});

it("refuses names that are taken or the app's own, one post's link, and files it can't show", async () => {
  await put(box.media, "taken/note.txt");
  for (const folder of ["taken", "TAKEN", "apps", "Singles", "a b", "", "con", "../up"]) expect([folder, (await createOwnFolder({ folder })).ok]).toEqual([folder, false]);
  expect(await createOwnFolder({ folder: newName(), linked: { site: "url", account: "https://x.com/alice/status/2120165612320411776" } })).toMatchObject({ ok: false, error: expect.stringContaining("one post") });
  const folder = newName();
  await createOwnFolder({ folder });
  const ask = (query: Record<string, string>, body = Buffer.from("x")) => receiveOwnFile(new URLSearchParams({ account: folder, name: "a.jpg", size: "1", modified: "0", upload: upload(), offset: "0", ...query }), body);
  expect(await ask({ name: "a.exe" })).toMatchObject({ ok: false, status: 400 });
  expect(await ask({ account: "nowhere" })).toMatchObject({ ok: false, status: 404 });
  expect(await ask({ account: ".." })).toMatchObject({ ok: false });
  expect(await ask({ size: "2" }, Buffer.from("xyz"))).toMatchObject({ ok: false, status: 413 });
  expect(await ask({ size: String(OWN_PART_BYTES * 2) }, Buffer.alloc(OWN_PART_BYTES + 1))).toMatchObject({ ok: false, status: 413 });
  expect(await filesIn(folder)).toEqual([]);
});

it("takes back a folder nothing arrived in, and only that", async () => {
  process.env.GATHER_TEST_RECYCLE_DIR = join(box.root, "bin");
  try {
    const [empty, used] = [newName(), newName()];
    for (const folder of [empty, used]) await createOwnFolder({ folder });
    await send(used, "a.jpg", Buffer.from("a"));
    await discardOwnFolder(empty);
    await discardOwnFolder(used);
    expect(await stat(join(box.media, empty)).catch(() => null)).toBeNull();
    expect(await filesIn(used)).toHaveLength(1);
  } finally {
    delete process.env.GATHER_TEST_RECYCLE_DIR;
  }
});

it("reads the date a camera or phone saved in a photo and a video", async () => {
  const { default: sharp } = await import("sharp");
  const photo = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } })
    .withExif({ IFD0: { DateTime: "2020:01:01 00:00:00" }, IFD2: { DateTimeOriginal: "2019:07:08 09:10:11" } })
    .jpeg()
    .toBuffer();
  expect(await dateInside(await put(box.root, "photo.jpg", photo))).toBe(new Date(2019, 6, 8, 9, 10, 11).getTime());
  const atom = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const mvhd = Buffer.alloc(24);
  const taken = Date.UTC(2021, 1, 3, 4, 5, 6);
  mvhd.writeUInt32BE((taken - Date.UTC(1904, 0, 1)) / 1000, 4);
  const film = Buffer.concat([atom("ftyp", Buffer.from("isom")), atom("mdat", Buffer.alloc(99)), atom("moov", atom("mvhd", mvhd))]);
  expect(await dateInside(await put(box.root, "film.mp4", film))).toBe(taken);
  expect(await dateInside(await put(box.root, "broken.mp4", Buffer.from("no film")))).toBeNull();
  expect(await dateInside(await put(box.root, "broken.jpg", Buffer.from("no photo")))).toBeNull();
});

it("a file whose last answer got lost isn't added again, whichever copy of the server's code is asked", async () => {
  const folder = newName();
  await createOwnFolder({ folder });
  const query = new URLSearchParams({ account: folder, name: "a.jpg", size: "1", modified: "0", upload: upload(), offset: "0" });
  expect(await receiveOwnFile(query, Buffer.from("x"))).toEqual({ ok: true, done: true, added: true });
  vi.resetModules();
  const other = await import("@/server/own-files");
  expect(other.receiveOwnFile).not.toBe(receiveOwnFile);
  expect(await other.receiveOwnFile(query, Buffer.from("x"))).toEqual({ ok: true, done: true, added: true });
});
