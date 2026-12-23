import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sweepPartFiles } from "@/server/runner";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();

describe("sweepPartFiles", () => {
  it("deletes only unfinished files, in every folder below, and nothing for a relative or missing folder", async () => {
    const dir = join(box.media, "sweep");
    const unfinished = ["Image/a.jpg.part", "Image/A.JPG.PART-frag0", "Video/deep/b.mp4.part-Frag3", "Video/deep/b.mp4.part-Frag4.part"];
    const finished = ["Image/Outfit.PART-B.png", "Image/c.jpg", "Image/reddit_1 Set.part-2.jpg", "Image/x.mp4.part-Frag3.mp4", "Image/x.part-Frag.jpg", "Image/x.partial", "Video/deep/b.mp4"];
    for (const name of [...unfinished, ...finished]) await put(dir, name);

    expect(await sweepPartFiles(dir)).toBe(unfinished.length);
    expect((await readdir(join(dir, "Image"))).sort()).toEqual(finished.slice(0, -1).map((name) => name.slice("Image/".length)));
    expect(await readdir(join(dir, "Video", "deep"))).toEqual(["b.mp4"]);

    expect(await sweepPartFiles("relative/dir")).toBe(0);
    expect(await sweepPartFiles(join(box.media, "missing"))).toBe(0);
  });
});
