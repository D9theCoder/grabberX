import { describe, expect, it } from "vitest";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import { cacheLabel, copyOfFile, itemOf, listedItems, parseCopies, stillHeld, withCopy } from "./smooth-copies";
import type { CachedCopy } from "./smooth-copies";

const copy = (id: string, change: Partial<CachedCopy> = {}): CachedCopy => ({
  id,
  account: "alice",
  path: "Video/1_1.mp4",
  version: "v1",
  madeWith: "RIFE 4.26, 120 fps",
  bytes: 1000,
  addedAt: 5,
  ...change,
});

describe("the cached smoothed videos", () => {
  it("reads back what was written, and drops what it can't read", () => {
    expect(parseCopies(JSON.stringify([copy("a"), { id: "b" }, null, 3]))).toEqual([copy("a")]);
    expect(parseCopies(JSON.stringify([{ ...copy("a"), bytes: "x", addedAt: null }]))).toEqual([copy("a", { bytes: null, addedAt: 0 })]);
    for (const text of [null, "", "{", "{}"]) expect(parseCopies(text)).toEqual([]);
  });

  it("holds each video once, and only those the phone still has", () => {
    const copies = withCopy(withCopy([copy("a")], copy("b")), copy("a", { bytes: 2 }));
    expect(copies.map(({ id, bytes }) => [id, bytes])).toEqual([["a", 2], ["b", 1000]]);
    expect(stillHeld(copies, ["b", "gone"])).toEqual([copy("b")]);
  });

  it("says how far caching is", () => {
    expect(cacheLabel({ kind: "none" })).toBe("Cache locally");
    expect(cacheLabel({ kind: "caching", share: 0.429 })).toBe("Caching 42%");
    expect(cacheLabel({ kind: "cached" })).toBe("Cached");
  });

  it("finds the one made from a file as it is now", () => {
    const file = { account: "alice", folder: "Video", filename: "1_1.mp4", v: "v1" };
    expect(copyOfFile([copy("a")], file)?.id).toBe("a");
    expect(copyOfFile([copy("a")], { ...file, v: "v2" })).toBeNull();
    expect(copyOfFile([copy("a")], { ...file, account: "bob" })).toBeNull();
  });

  it("lists the PC's videos, and the cached ones once the PC is away", () => {
    const waiting: SmoothItem = { ...itemOf(copy("w")), state: "waiting" };
    expect(listedItems([waiting], [copy("w")], false)).toEqual([waiting]);
    // Deleted on the PC since, but still here to play or remove.
    expect(listedItems([waiting], [copy("a")], false).map(({ id }) => id)).toEqual(["w", "a"]);
    expect(listedItems([waiting], [copy("a")], true)).toEqual([itemOf(copy("a"))]);
    expect(listedItems(null, [], false)).toEqual([]);
    expect(itemOf(copy("a"))).toMatchObject({ state: "saved", id: "a" });
  });
});
