import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DerivativeCache, moveOfflineCopies } from "@/server/offline/cache";

const KEY = "a".repeat(40);
/** Files a user might keep in a folder they chose for the copies, with names grabberX's own leftovers could look like. */
const THEIRS = ["draft.tmp", "holiday.jpg", "notes.jpeg.pass", "photo.png"];

let root = "";
let dir = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gather-copies-"));
  dir = join(root, "from");
  await new DerivativeCache(() => dir).writeBytes(KEY, "avif", Buffer.from("copy"));
  for (const name of THEIRS) await writeFile(join(dir, name), "theirs");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("a copies folder the user also keeps files in", () => {
  it("only ever deletes what grabberX made", async () => {
    await writeFile(join(dir, `${KEY}.jpg`), "a copy of the first version");
    const cache = new DerivativeCache(() => dir);
    await cache.load();
    expect(cache.bytes).toBe(4);
    await cache.prune(0, new Set());
    expect((await readdir(dir)).sort()).toEqual(THEIRS);
  });

  it("only moves what grabberX made", async () => {
    const to = join(root, "to");
    expect(await moveOfflineCopies(dir, to)).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(THEIRS);
    expect(await readdir(to)).toEqual([`${KEY}.avif`]);
  });
});
