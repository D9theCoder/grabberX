import { describe, expect, it } from "vitest";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import { cacheHint, cacheLabel, copyOfFile, itemOf, listedItems, parseCopies, parseRemoved, REMOVED_REMEMBERED, stillHeld, withCopy, withPlayed, withRemoved } from "./smooth-copies";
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

  it("reads back which were kept because they were played", () => {
    const played = copy("p", { played: true });
    expect(parseCopies(JSON.stringify([played, { ...copy("a"), played: "yes" }]))).toEqual([played, copy("a")]);
  });

  it("never turns one cached on purpose into a played one, and caching a played one keeps it on purpose", () => {
    const manual = [copy("a")];
    expect(withPlayed(manual, copy("a"))).toBe(manual);
    const played = withPlayed(manual, copy("p"));
    expect(played.map(({ id, played: was }) => [id, was ?? false])).toEqual([["p", true], ["a", false]]);
    expect(withPlayed(played, copy("p"))).toBe(played);
    expect(withCopy(played, copy("p", { played: true }))[0]).toEqual(copy("p"));
    expect(itemOf(copy("p", { played: true }))).not.toHaveProperty("played");
  });

  it("keeps the played ones the phone still holds, and those it now holds on purpose as such", () => {
    const copies = [copy("a"), copy("p", { played: true }), copy("q", { played: true }), copy("r", { played: true })];
    // "q" was let go by the played ones' limit; "r" was cached on purpose meanwhile; "a" is not a played one.
    expect(stillHeld(copies, ["a", "r"], ["p", "a"])).toEqual([copy("a"), copy("p", { played: true }), copy("r")]);
    expect(stillHeld([copy("a")], [], ["a"])).toEqual([]);
  });

  it("plays one cached on purpose over a newer played one of the same video", () => {
    const file = { account: "alice", folder: "Video", filename: "1_1.mp4", v: "v1" };
    expect(copyOfFile([copy("p", { played: true }), copy("a")], file)?.id).toBe("a");
    expect(copyOfFile([copy("p", { played: true }), copy("q", { played: true })], file)?.id).toBe("p");
  });

  it("says a played one can still be kept on purpose", () => {
    expect(cacheLabel({ kind: "played" })).toBe("Cache locally");
    expect(cacheHint({ kind: "played" })).toContain("Tap to keep it");
  });

  it("remembers the videos removed by hand, each once, newest last, up to a limit", () => {
    expect(withRemoved(["a", "b"], "a", true)).toEqual(["b", "a"]);
    expect(withRemoved(["a", "b"], "a", false)).toEqual(["b"]);
    const many = Array.from({ length: REMOVED_REMEMBERED }, (_, index) => `v${index}`);
    const more = withRemoved(many, "new", true);
    expect(more).toHaveLength(REMOVED_REMEMBERED);
    expect(more[0]).toBe("v1");
    expect(more.at(-1)).toBe("new");
    expect(parseRemoved(JSON.stringify(["a", 3, "b"]))).toEqual(["a", "b"]);
    for (const text of [null, "", "{", "{}"]) expect(parseRemoved(text)).toEqual([]);
  });
});
