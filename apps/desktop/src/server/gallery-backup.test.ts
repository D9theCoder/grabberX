import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAlbum, exportMarks, getAccountMarks, importMarks, listAlbums, saveResume, setFavorites } from "@/server/gallery-state";
import { keepDailyCopy } from "@/server/gallery-backup";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
const copies = async () => (await readdir(join(box.home, "backups"))).sort();

describe("copies of gallery.json", () => {
  it("bring the marks back when the file is damaged", async () => {
    await setFavorites("acct", ["100"], true);
    // The day's copy is made before its first change, so this one holds the first favorite.
    await setFavorites("acct", ["200"], true);
    expect(await copies()).toHaveLength(1);
    await writeFile(join(box.home, "gallery.json"), '{"baseline": 1, "acc');
    expect((await getAccountMarks("acct")).favorites).toEqual(["100"]);
    expect((await readdir(box.home)).some((name) => name.startsWith("gallery.json.corrupt-"))).toBe(true);
  });

  it("are kept for the last 14 days with a change", async () => {
    const file = join(box.home, "gallery.json");
    for (let day = 1; day <= 20; day += 1) await keepDailyCopy(file, new Date(2030, 0, day));
    const names = await copies();
    expect(names).toHaveLength(14);
    expect([names[0], names.at(-1)]).toEqual(["gallery-2030-01-07.json", "gallery-2030-01-20.json"]);
  });
});

describe("importMarks", () => {
  it("adds what is missing and takes nothing away", async () => {
    await setFavorites("one", ["1", "2"], true);
    await saveResume("one", "Video/1_1.mp4", 30, 100);
    await createAlbum("Cats", [{ account: "one", key: "1" }]);
    const file = await exportMarks();

    await setFavorites("one", ["2"], false);
    await setFavorites("one", ["3"], true);
    await saveResume("one", "Video/1_1.mp4", 60, 100);
    expect(await importMarks(file)).toEqual({ favorites: 1, albums: 0, posts: 0 });
    const marks = await getAccountMarks("one");
    expect(marks.favorites.sort()).toEqual(["1", "2", "3"]);
    expect(marks.resume["Video/1_1.mp4"]).toEqual({ position: 60, duration: 100 });

    // Another PC made its own album of that name.
    const other = JSON.parse(file) as { albums: { id: string; name: string; posts: { account: string; key: string }[] }[] };
    other.albums = [{ ...other.albums[0]!, id: "abcdef123456", name: "cats", posts: [{ account: "one", key: "9" }] }];
    expect(await importMarks(JSON.stringify(other))).toEqual({ favorites: 0, albums: 0, posts: 1 });
    expect((await listAlbums()).map(({ name, posts }) => [name, posts.length])).toEqual([["Cats", 2]]);
  });

  it("refuses anything else", async () => {
    for (const text of ["", "[]", '{"accounts":{}}']) expect(await importMarks(text)).toBeNull();
    await put(box.home, "unused");
    expect(JSON.parse(await readFile(join(box.home, "gallery.json"), "utf8"))).toHaveProperty("baseline");
  });
});
