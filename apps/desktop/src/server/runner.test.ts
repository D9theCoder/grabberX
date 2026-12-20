import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PART_FILE, sweepPartFiles } from "@/server/runner";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();

describe("PART_FILE", () => {
  it.each(["x.jpg.part", "x.JPG.PART", "x.mp4.part-Frag3", "x.mp4.part-Frag12.part", "x.mp4.Part-frag0"])("matches gallery-dl's unfinished %s", (name) => {
    expect(PART_FILE.test(name)).toBe(true);
  });

  it.each([
    "reddit_abc12 My set.part-2.jpg",
    "Outfit.PART-B.png",
    "Cosplay.part-2",
    "x.part-Frag.jpg",
    "x.mp4.part-Frag3.mp4",
    "x.jpg",
    "part.jpg",
    "x.partial",
  ])("leaves the finished %s alone", (name) => {
    expect(PART_FILE.test(name)).toBe(false);
  });

  it("strips to the final name for the progress watcher", () => {
    expect("x.mp4.part-Frag3.part".replace(PART_FILE, "")).toBe("x.mp4");
    expect("x.jpg.part".replace(PART_FILE, "")).toBe("x.jpg");
  });
});

describe("sweepPartFiles", () => {
  it("deletes only unfinished files, in every folder below", async () => {
    const dir = join(box.media, "sweep");
    const unfinished = ["Image/a.jpg.part", "Video/deep/b.mp4.part-Frag3", "Video/deep/b.mp4.part-Frag4.part"];
    const finished = ["Image/reddit_1 Set.part-2.jpg", "Image/c.jpg", "Video/deep/b.mp4"];
    for (const name of [...unfinished, ...finished]) await put(dir, name);

    expect(await sweepPartFiles(dir)).toBe(unfinished.length);
    expect((await readdir(join(dir, "Image"))).sort()).toEqual(["c.jpg", "reddit_1 Set.part-2.jpg"]);
    expect(await readdir(join(dir, "Video", "deep"))).toEqual(["b.mp4"]);
  });

  it("does nothing for a relative or missing folder", async () => {
    expect(await sweepPartFiles("relative/dir")).toBe(0);
    expect(await sweepPartFiles(join(box.media, "missing"))).toBe(0);
  });
});
