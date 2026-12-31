import { rm } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { unpackLooks } from "@grabberx/shared/lib/looks-file";
import { mostAlike } from "@grabberx/shared/lib/similar";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { moveAccountFolder } from "@/server/library";
import { forgetTrees } from "@/server/media-tree";
import { clearLooks, closeLooks, lookStamps, packedLooks, readLooks, similarGroups, similarProgress, similarTo } from "@/server/similar";
import { similarFolder } from "@/server/similar/model";
import { saveSettings } from "@/server/store";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
const draw = (body: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480">${body}</svg>`)).png().toBuffer();
const beach = (x: number, sun: string) => draw(`<rect width="640" height="480" fill="#7ec8f0"/><rect y="300" width="640" height="180" fill="#e8d08a"/><rect y="230" width="640" height="80" fill="#2a6fb0"/><circle cx="${x}" cy="90" r="45" fill="${sun}"/>`);
const chart = (step: number) => draw(`<rect width="640" height="480" fill="white"/>${[1, 2, 3, 4, 5, 6].map((at) => `<rect x="${at * 90}" y="${400 - ((at * step) % 7) * 45}" width="50" height="${((at * step) % 7) * 45}" fill="black"/>`).join("")}`);

describe.skipIf(!similarFolder())("more like this, with the real model", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await saveSettings({ mediaRoot: box.media });
    const id = (n: number) => `18000000000000000${n}`;
    await put(box.media, `ann/Image/${id(11)}_1.png`, await beach(100, "#ffe"));
    // Of the same post, so it is beside it already.
    await put(box.media, `ann/Image/${id(11)}_2.png`, await beach(110, "#ffe"));
    await put(box.media, `ann/Image/${id(12)}_1.png`, await chart(2));
    await put(box.media, `ben/Image/${id(13)}_1.png`, await beach(480, "#fc6"));
    await put(box.media, `ben/Image/${id(14)}_1.png`, await chart(3));
    await put(box.media, `ben/Image/${id(15)}_1.png`, "not a picture");
    for (const account of ["ann", "ben"]) await put(box.media, `${account}/archive.sqlite3`, "");
  });
  afterAll(closeLooks);

  it("finds the most alike in every account first, leaves out its own post, and looks at each picture once", async () => {
    const from = "Image/1800000000000000011_1.png";
    await similarTo("ann", from);
    await readLooks();
    expect(similarProgress()).toEqual({ running: false, done: 5, total: 5 });

    const found = await similarGroups("ann", from);
    // With nothing new to look at, the answer itself is final: the page must not say it is still looking.
    expect(found.progress).toEqual({ running: false, done: 0, total: 0 });
    expect(found.files[0]).toEqual({ account: "ben", path: "Image/1800000000000000013_1.png" });
    expect(found.files.map(({ path }) => path)).not.toContain("Image/1800000000000000011_2.png");
    expect(found.groups.flatMap(({ account, items }) => items.map(({ path }) => `${account}/${path}`)).sort()).toEqual(found.files.map(({ account, path }) => `${account}/${path}`).sort());
    expect((await similarTo("ben", "Image/1800000000000000014_1.png")).files[0]).toEqual({ account: "ann", path: "Image/1800000000000000012_1.png" });
    expect(await similarTo("ben", "Image/1800000000000000015_1.png")).toMatchObject({ files: [], problem: "unreadable" });
    await readLooks();
    expect(similarProgress().total).toBe(0);

    // A phone finds the same from its copy.
    const stamps = await lookStamps();
    expect([...stamps.keys()].sort()).toEqual(["ann", "ben"]);
    const copy = unpackLooks(await packedLooks("ben"))!;
    const own = unpackLooks(await packedLooks("ann"))!;
    const at = own.paths.indexOf(from) * 384;
    expect(copy.paths[mostAlike(own.looks.subarray(at, at + 384), copy.looks, { most: 1, least: 0 })[0]!.index]).toBe("Image/1800000000000000013_1.png");

    await moveAccountFolder("ben", "bob");
    expect((await similarTo("ann", from)).files[0]).toEqual({ account: "bob", path: "Image/1800000000000000013_1.png" });
    await readLooks();
    expect(similarProgress().total).toBe(0);

    await rm(join(box.media, "bob/Image/1800000000000000013_1.png"));
    forgetTrees();
    await readLooks();
    expect((await similarTo("ann", from)).files.map(({ path }) => path)).not.toContain("Image/1800000000000000013_1.png");

    await clearLooks();
    await readLooks();
    expect(similarProgress()).toMatchObject({ running: false, total: 5 });
  });
});
