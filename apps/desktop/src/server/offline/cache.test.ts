import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DerivativeCache, moveOfflineCopies } from "@/server/offline/cache";
import { makeSandbox, put } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

const KEY = "a".repeat(40);
/** Files a user might keep in a folder they chose for the copies, with names grabberX's own leftovers could look like. */
const THEIRS = ["draft.tmp", "holiday.jpg", "notes.jpeg.pass", "photo.png"];

let box: Sandbox;
let dir = "";

beforeEach(async () => {
  box = await makeSandbox();
  dir = join(box.root, "from");
  await new DerivativeCache(() => dir).writeBytes(KEY, "avif", Buffer.from("copy"));
  for (const name of THEIRS) await put(dir, name, "theirs");
});

afterEach(() => box.remove());

describe("a copies folder the user also keeps files in", () => {
  it("clears every copy and marker grabberX made, and nothing of theirs", async () => {
    const cache = new DerivativeCache(() => dir);
    await cache.recordPass("b".repeat(40), 10, "mp4");
    expect(await cache.clear()).toBe(4);
    expect(cache.bytes).toBe(0);
    expect((await readdir(dir)).sort()).toEqual([...THEIRS].sort());
  });

  it("only ever deletes what grabberX made", async () => {
    await put(dir, `${KEY}.jpg`, "a copy of the first version");
    const cache = new DerivativeCache(() => dir);
    await cache.load();
    expect(cache.bytes).toBe(4);
    await cache.prune(0, new Set());
    expect((await readdir(dir)).sort()).toEqual(THEIRS);
  });

  it("only moves what grabberX made", async () => {
    const to = join(box.root, "to");
    expect(await moveOfflineCopies(dir, to)).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(THEIRS);
    expect(await readdir(to)).toEqual([`${KEY}.avif`]);
  });

  it("puts back what it moved when a later copy can't be moved", async () => {
    const to = join(box.root, "to");
    const second = `${"b".repeat(40)}.avif`;
    await put(dir, second, "copy");
    // A folder in its place, which no file can replace.
    await put(to, `${second}/inside.txt`);
    await expect(moveOfflineCopies(dir, to)).rejects.toThrow();
    expect((await readdir(dir)).sort()).toEqual([...THEIRS, `${KEY}.avif`, second].sort());
    expect(await readdir(to)).toEqual([second]);
  });
});
