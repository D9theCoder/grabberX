import { describe, expect, it } from "vitest";
import { bytesOver, limitNote, MB, parseSizeGB, sizeChoices, sizeIndex, sizeInGB, sizeLabel, storageParts, usedAndFree } from "./storage";

const GB = 1024 * MB;
const range = { minMB: 500, maxMB: 1_000_000 };

describe("the sizes a limit can have", () => {
  it("always holds the saved size exactly, once, whatever it is", () => {
    expect(sizeChoices(range, 2000, 8 * GB)).toEqual([512, 1024, 2000, 5120]);
    expect(sizeChoices(range, 2048, 8 * GB)).toEqual([512, 1024, 2048, 5120]);
    expect(sizeChoices(range, 777_777, 8 * GB)).toEqual([512, 1024, 2048, 5120, 777_777]);
  });

  it("offers what the device could hold, at least a few, and stays in range", () => {
    expect(sizeChoices(range, null, 100 * MB)).toEqual([512, 1024, 2048]);
    expect(sizeChoices({ minMB: 128, maxMB: 1024 }, null, null)).toEqual([256, 512, 1024]);
  });

  it("finds a size's place", () => {
    expect(sizeIndex([512, 1024, 2048], 1024)).toBe(1);
    expect(sizeIndex([512, 1024, 2048], 1500)).toBe(1);
    expect(sizeIndex([512, 1024], 10)).toBe(0);
  });

  it("reads a size typed in GB", () => {
    expect(parseSizeGB("3", range)).toEqual({ mb: 3072 });
    expect(parseSizeGB(" 1,5 ", range)).toEqual({ mb: 1536 });
    expect(parseSizeGB("0.1", range)).toEqual({ error: "Use 500 MB or more." });
    expect(parseSizeGB("99999", range)).toHaveProperty("error");
    for (const text of ["", "lots", "-2", "1.2.3", "1e3"]) expect(parseSizeGB(text, range), text).toHaveProperty("error");
    expect([sizeInGB(2000), sizeInGB(2048), sizeLabel(500)]).toEqual(["1.95", "2", "500 MB"]);
  });
});

describe("what a lower limit removes", () => {
  it("is what is over it", () => {
    expect(bytesOver(3 * GB, 2048)).toBe(GB);
    expect(bytesOver(GB, 2048)).toBe(0);
  });

  it("leaves what no limit removes, and counts how far a cache is brought down", () => {
    expect(bytesOver(3 * GB, 1024, { fixedBytes: 2 * GB })).toBe(GB);
    expect(bytesOver(3 * GB, 1024, { fixedBytes: 3 * GB })).toBe(0);
    expect(bytesOver(2000 * MB, 1000, { trimTo: 0.9 })).toBe(1100 * MB);
  });
});

it("draws each item in its own colour, whatever the others take", () => {
  const items = [0, 30, 10].map((bytes, index) => ({ label: `i${index}`, bytes }));
  const parts = storageParts(items);
  expect(parts.map((part) => [part.label, part.share])).toEqual([["i1", 0.75], ["i2", 0.25]]);
  expect(storageParts([{ label: "i0", bytes: 5 }, ...items.slice(1)])[1]!.light).toBe(parts[0]!.light);
  expect(storageParts(items.slice(0, 1))).toEqual([]);
});

it("says what a new limit does before it is saved", () => {
  expect(limitNote(3 * GB, 2048, {}, "Oldest first.")).toBe("About 1 GB will be removed. Oldest first.");
  expect(limitNote(GB, 2048, {}, "Oldest first.")).toBe("Nothing stored now is removed.");
  expect([usedAndFree(GB, 2 * GB), usedAndFree(null, GB), usedAndFree(null, null)]).toEqual(["1 GB used · 2 GB free", "1 GB free", ""]);
});
