import { describe, expect, it } from "vitest";
import { sealedAccountOf, sealedFileOf, sealedFileSchema, sealedFolderSchema } from "./drive-remote";

const good = { p: "Image/1_1.jpg", s: 10, m: 1.5, t: 0, b: 65536 };
const odd = [undefined, null, "", "1", true, 0, -1, 1, 1.5, NaN, Infinity, 2 ** 53, [], {}];

describe("reading a sealed record by hand", () => {
  it("accepts and refuses what the schema does, whatever a field holds", () => {
    const records: unknown[] = [...odd, good, { ...good, w: 4, h: 3, d: 1.25 }];
    for (const field of ["p", "s", "m", "t", "b", "w", "h", "d"]) {
      for (const value of odd) records.push({ ...good, [field]: value });
      const { [field]: _left, ...without } = good as Record<string, unknown>;
      records.push(without);
    }
    for (const record of records) {
      expect(sealedFileOf(record) !== null, JSON.stringify(record)).toBe(sealedFileSchema.safeParse(record).success);
    }
  });

  it("reads a folder's account as the schema does", () => {
    for (const record of [...odd, ...odd.map((a) => ({ a })), { a: "alice", more: 1 }]) {
      expect(sealedAccountOf(record)).toBe(sealedFolderSchema.safeParse(record).data?.a ?? null);
    }
  });
});
