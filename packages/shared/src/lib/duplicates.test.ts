import { describe, expect, it } from "vitest";
import { dhashOf, findDuplicates, sharedSizes } from "./duplicates";
import type { Fingerprinted } from "./duplicates";

const file = (id: string, extra: Partial<Fingerprinted> = {}): Fingerprinted => ({
  id,
  account: id.split("/")[0]!,
  path: id.split("/").slice(1).join("/"),
  kind: "image",
  size: 100,
  addedAt: 1,
  ...extra,
});

describe("dhashOf", () => {
  it("sets a bit where a pixel is brighter than the next, and lists only sizes more than one file has", () => {
    const falling = Array.from({ length: 72 }, (_, index) => 255 - (index % 9) * 10);
    expect(dhashOf(falling)).toBe("ffffffffffffffff");
    const rising = Array.from({ length: 72 }, (_, index) => (index % 9) * 10);
    expect(dhashOf(rising)).toBe("0000000000000000");

    expect([...sharedSizes([{ size: 1 }, { size: 2 }, { size: 2 }, { size: 0 }, { size: 0 }])]).toEqual([2]);
  });
});

describe("findDuplicates", () => {
  it("groups exact copies and lookalike photos, also in a crowded band, but not plain pictures", () => {
    const plain = [file("a/red.png", { dhash: "0000000000000000", size: 10 }), file("a/blue.png", { dhash: "0000000000000000", size: 11 })];
    expect(findDuplicates(plain)).toEqual([]);
    const copies = [file("a/1.png", { dhash: "0000000000000000", sha1: "x" }), file("b/1.png", { dhash: "0000000000000000", sha1: "x" })];
    expect(findDuplicates(copies).map((group) => group.match)).toEqual(["exact"]);

    {
      const groups = findDuplicates([
        file("b/Image/2.jpg", { sha1: "aa", addedAt: 5 }),
        file("a/Image/1.jpg", { sha1: "aa", addedAt: 2 }),
        file("a/Image/3.jpg", { sha1: "bb" }),
      ]);
      expect(groups).toEqual([{ match: "exact", files: [expect.objectContaining({ id: "a/Image/1.jpg" }), expect.objectContaining({ id: "b/Image/2.jpg" })], spare: 100 }]);
    }

    {
      const groups = findDuplicates([
        file("a/small.jpg", { dhash: "f0f0f0f0f0f0f0f0", width: 600, height: 400, size: 50 }),
        file("a/big.jpg", { dhash: "f0f0f0f0f0f0f0f3", width: 1200, height: 800, size: 200 }),
        file("a/other.jpg", { dhash: "0f0f0f0f0f0f0f0f" }),
      ]);
      expect(groups).toHaveLength(1);
      expect(groups[0]!.match).toBe("similar");
      expect(groups[0]!.files.map((entry) => entry.id)).toEqual(["a/big.jpg", "a/small.jpg"]);
      expect(groups[0]!.spare).toBe(50);
    }

    {
      const many = Array.from({ length: 400 }, (_, index) => file(`a/${index}.jpg`, { dhash: `f0f0${index.toString(16).padStart(12, "0")}` }));
      const twins = [file("a/x.jpg", { dhash: "f0f0ffffffff0000" }), file("a/y.jpg", { dhash: "f0f0ffffffff0000" })];
      const groups = findDuplicates([...many, ...twins], 0);
      expect(groups.find((group) => group.files.some((entry) => entry.id === "a/x.jpg"))?.files).toHaveLength(2);
    }
  });
});
