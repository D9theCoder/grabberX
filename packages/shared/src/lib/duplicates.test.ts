import { describe, expect, it } from "vitest";
import { dhashOf, findDuplicates, hammingHex, sharedSizes } from "./duplicates";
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

describe("hammingHex", () => {
  it("counts differing bits", () => {
    expect(hammingHex("0000000000000000", "0000000000000000")).toBe(0);
    expect(hammingHex("ffffffffffffffff", "0000000000000000")).toBe(64);
    expect(hammingHex("0000000000000001", "0000000000000003")).toBe(1);
  });
});

describe("dhashOf", () => {
  it("sets a bit where a pixel is brighter than the next", () => {
    const falling = Array.from({ length: 72 }, (_, index) => 255 - (index % 9) * 10);
    expect(dhashOf(falling)).toBe("ffffffffffffffff");
    const rising = Array.from({ length: 72 }, (_, index) => (index % 9) * 10);
    expect(dhashOf(rising)).toBe("0000000000000000");
  });
});

describe("sharedSizes", () => {
  it("lists only sizes more than one file has, never 0", () => {
    expect([...sharedSizes([{ size: 1 }, { size: 2 }, { size: 2 }, { size: 0 }, { size: 0 }])]).toEqual([2]);
  });
});

describe("findDuplicates", () => {
  it("doesn't call plain pictures the same picture, but still finds them as exact copies", () => {
    const plain = [file("a/red.png", { dhash: "0000000000000000", size: 10 }), file("a/blue.png", { dhash: "0000000000000000", size: 11 })];
    expect(findDuplicates(plain)).toEqual([]);
    const copies = [file("a/1.png", { dhash: "0000000000000000", sha1: "x" }), file("b/1.png", { dhash: "0000000000000000", sha1: "x" })];
    expect(findDuplicates(copies).map((group) => group.match)).toEqual(["exact"]);
  });

  it("groups exact copies across accounts and keeps the earliest", () => {
    const groups = findDuplicates([
      file("b/Image/2.jpg", { sha1: "aa", addedAt: 5 }),
      file("a/Image/1.jpg", { sha1: "aa", addedAt: 2 }),
      file("a/Image/3.jpg", { sha1: "bb" }),
    ]);
    expect(groups).toEqual([{ match: "exact", files: [expect.objectContaining({ id: "a/Image/1.jpg" }), expect.objectContaining({ id: "b/Image/2.jpg" })], spare: 100 }]);
  });

  it("puts lookalike photos together, the largest picture first", () => {
    const groups = findDuplicates([
      file("a/small.jpg", { dhash: "f0f0f0f0f0f0f0f0", width: 600, height: 400, size: 50 }),
      file("a/big.jpg", { dhash: "f0f0f0f0f0f0f0f3", width: 1200, height: 800, size: 200 }),
      file("a/other.jpg", { dhash: "0f0f0f0f0f0f0f0f" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.match).toBe("similar");
    expect(groups[0]!.files.map((entry) => entry.id)).toEqual(["a/big.jpg", "a/small.jpg"]);
    expect(groups[0]!.spare).toBe(50);
  });

  it("doesn't chain lookalikes into one group", () => {
    const [a, b, c] = ["f0f0f0f0f0f0f0f0", "f0f0f0f0f0f0f0ff", "f0f0f0f0f0f0ffff"];
    const groups = findDuplicates([file("a/1.jpg", { dhash: a, size: 30 }), file("a/2.jpg", { dhash: b, size: 20 }), file("a/3.jpg", { dhash: c, size: 10 })]);
    expect(groups.map((group) => group.files.map((entry) => entry.id))).toEqual([["a/1.jpg", "a/2.jpg"]]);
  });

  it("leaves photos further apart than the limit, and videos without a hash", () => {
    expect(findDuplicates([file("a/1.jpg", { dhash: "f0f0f0f0f0f0f0f0" }), file("a/2.jpg", { dhash: "f0f0f0f0f0f0f0ef" })])).toEqual([]);
    expect(findDuplicates([file("a/1.mp4", { kind: "video", dhash: "00" }), file("a/2.mp4", { kind: "video", dhash: "00" })])).toEqual([]);
  });

  it("still groups identical hashes in a crowded band", () => {
    const many = Array.from({ length: 400 }, (_, index) => file(`a/${index}.jpg`, { dhash: `f0f0${index.toString(16).padStart(12, "0")}` }));
    const twins = [file("a/x.jpg", { dhash: "f0f0ffffffff0000" }), file("a/y.jpg", { dhash: "f0f0ffffffff0000" })];
    const groups = findDuplicates([...many, ...twins], 0);
    expect(groups.find((group) => group.files.some((entry) => entry.id === "a/x.jpg"))?.files).toHaveLength(2);
  });
});
