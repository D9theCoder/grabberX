import { describe, expect, it } from "vitest";
import type { OfflineIndexFile, OfflineIndexResponse } from "@/lib/offline";
import { applyIndex, parseListing } from "./listing";

const file = (id: string, v = "1"): OfflineIndexFile => ({
  id: `a/${id}`,
  account: "a",
  folder: "",
  filename: id,
  kind: "image",
  size: 1,
  mtime: 1,
  v,
});

const response = (over: Partial<OfflineIndexResponse>): OfflineIndexResponse => ({
  ok: true,
  enabled: true,
  version: "v2",
  generatedAt: "",
  incremental: true,
  accounts: [],
  files: [],
  totalFiles: 0,
  ...over,
});

const held = { version: "v1", fetchedAt: 0, accounts: [], files: [file("one"), file("two")] };

describe("applyIndex", () => {
  it("takes a full answer as it is", () => {
    expect(applyIndex(held, response({ incremental: false, files: [file("three")], totalFiles: 1 }), 5)).toEqual({
      version: "v2",
      fetchedAt: 5,
      accounts: [],
      files: [file("three")],
    });
  });

  it("applies added, changed and removed files", () => {
    const next = applyIndex(held, response({ files: [file("two", "9"), file("three")], removed: ["a/one"], totalFiles: 2 }), 5);
    expect(next?.files).toEqual([file("two", "9"), file("three")]);
  });

  it("keeps the same files array when nothing changed", () => {
    expect(applyIndex(held, response({ totalFiles: 2 }), 5)?.files).toBe(held.files);
  });

  it("gives up when the count doesn't match or there is nothing to change", () => {
    expect(applyIndex(held, response({ totalFiles: 3 }), 5)).toBeNull();
    expect(applyIndex(null, response({}), 5)).toBeNull();
  });
});

describe("parseListing", () => {
  it("reads back what was saved", () => {
    expect(parseListing(JSON.stringify(held))).toEqual(held);
  });

  it.each(["", "{", "null", "[]", '{"version":1}'])("treats %j as nothing saved", (text) => {
    expect(parseListing(text)).toBeNull();
  });
});
