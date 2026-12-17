import { describe, expect, it } from "vitest";
import type { OfflineIndexAccount, OfflineIndexFile } from "@grabberx/shared/lib/offline";
import {
  accountView,
  albumCards,
  filesByAccount,
  isNewAlbum,
  keepListedAlbums,
  parseHomeColumns,
  parsePinchMode,
  parseSeenAlbums,
  parseViews,
  renamedEntry,
  seenAlbum,
  seenAlbums,
  sortCards,
} from "./library";
import type { Listing } from "./listing";
import { parseListing, serializeListing, withFavorites, withoutFiles } from "./listing";

const snowflake = (ms: number) => ((BigInt(ms) - 1288834974657n) << 22n).toString();

function file(account: string, day: number): OfflineIndexFile {
  const filename = `${snowflake(Date.UTC(2025, 5, day, 12))}_1.jpg`;
  return { id: `${account}/Image/${filename}`, account, folder: "Image", filename, kind: "image", size: 1000, mtime: 0, v: "1" };
}

const account = (folder: string, count: number): OfflineIndexAccount => ({
  site: "x",
  folder,
  layout: "byType",
  imageCount: count,
  videoCount: 0,
  totalBytes: count * 1000,
});

function listing(): Listing {
  const files = [file("a", 1), file("b", 2), file("a", 3), file("b", 4), file("a", 5)];
  return { version: "1", fetchedAt: 0, accounts: [account("a", 3), account("b", 2), account("empty", 0)], files };
}

describe("filesByAccount", () => {
  it("groups once per file list and keeps each account's files in the list's order", () => {
    const list = listing();
    const grouped = filesByAccount(list);
    expect(grouped.get("a")?.map((f) => f.id)).toEqual([list.files[0]!.id, list.files[2]!.id, list.files[4]!.id]);
    expect(grouped.get("b")?.length).toBe(2);
    expect(filesByAccount(list)).toBe(grouped);
    // A favorite makes a new listing around the same files.
    expect(filesByAccount(withFavorites(list, "a", ["x"], true))).toBe(grouped);
    expect(filesByAccount({ ...list, files: [...list.files] })).not.toBe(grouped);
  });
});

describe("accountView", () => {
  it("holds only the account's own files, and none for one without files", () => {
    const list = listing();
    const view = accountView(list, "a");
    expect(view.files.length).toBe(3);
    expect([...view.source.values()].every((f) => f.account === "a")).toBe(true);
    expect(accountView(list, "empty").files.length).toBe(0);
    expect(accountView(list, "nobody").files.length).toBe(0);
  });

  it("hands back the same view until that account's own files change", () => {
    const list = listing();
    const view = accountView(list, "a");
    const other = withoutFiles(list, new Set([list.files[1]!.id]));
    expect(accountView(other, "a")).toBe(view);
    expect(accountView(withFavorites(other, "a", ["x"], true), "a")).not.toBe(view);
  });

  it("sees a file taken away, as the cached groups must not keep it", () => {
    const list = listing();
    expect(accountView(list, "a").files.length).toBe(3);
    const gone = withoutFiles(list, new Set([list.files[0]!.id]));
    expect(accountView(gone, "a").files.length).toBe(2);
  });
});

describe("albumCards", () => {
  it("covers each account with its newest post, and none for an empty one", () => {
    const list = listing();
    const cards = albumCards(list);
    expect(cards.map((card) => [card.folder, card.files])).toEqual([
      ["a", 3],
      ["b", 2],
      ["empty", 0],
    ]);
    expect(cards[0]!.cover?.id).toBe(list.files[4]!.id);
    expect(cards[1]!.cover?.id).toBe(list.files[3]!.id);
    expect(cards[2]!.cover).toBeUndefined();
  });

  it("keeps the same covers after a favorite and finds new ones when the files change", () => {
    const list = listing();
    const first = albumCards(list);
    const afterFavorite = albumCards(withFavorites(list, "a", ["x"], true));
    expect(afterFavorite.map((card) => card.cover)).toEqual(first.map((card) => card.cover));

    const newer = file("a", 20);
    const next = albumCards({ ...list, files: [...list.files, newer] });
    expect(next[0]!.cover?.id).toBe(newer.id);
    expect(next[0]!.files).toBe(4);
  });

  it("reads the cover again when the account's site changed under the same files", () => {
    const list = listing();
    albumCards(list);
    const other = { ...list, accounts: list.accounts.map((item) => (item.folder === "a" ? { ...item, site: "bluesky" as const } : item)) };
    expect(albumCards(other)[0]!.files).toBe(3);
  });

  it("round-trips compact v2 listing serialization and still reads legacy v1 JSON", () => {
    const list = listing();
    list.files[0] = { ...list.files[0]!, width: 1440, height: 1800 };
    list.files[1] = { ...list.files[1]!, kind: "video", duration: 12.5, v: "custom-v" };
    const compact = serializeListing(list);
    const plain = JSON.stringify(list);
    expect(compact.length).toBeLessThan(plain.length);
    expect(parseListing(compact)).toEqual(list);
    expect(parseListing(plain)).toEqual(list);
  });
});

describe("sortCards", () => {
  const cards = [
    { folder: "b", files: 1, bytes: 5, updatedAt: "2026-02-01T00:00:00.000Z" },
    { folder: "a", files: 3, bytes: 1 },
    { folder: "c", files: 2, bytes: 9, updatedAt: "2026-03-01T00:00:00.000Z" },
  ];
  const order = (sort: Parameters<typeof sortCards>[1], openedAt: Record<string, number> = {}) =>
    sortCards(cards, sort, openedAt).map((card) => card.folder);

  it("orders as the PC's Library does", () => {
    expect(order("name")).toEqual(["a", "b", "c"]);
    expect(order("size")).toEqual(["c", "b", "a"]);
    expect(order("files")).toEqual(["a", "c", "b"]);
    expect(order("updated")).toEqual(["c", "b", "a"]);
    // Never opened here: the last downloaded comes first.
    expect(order("opened", { a: 1 })).toEqual(["a", "c", "b"]);
  });

  it("puts the most viewed first, then the last opened, then by name", () => {
    const day = 24 * 60 * 60_000;
    const now = 30 * day;
    const views = {
      // Opened often, but weeks ago.
      a: { score: 4, at: 0, lastAt: 0 },
      // Opened twice this week.
      b: { score: 2, at: now - day, lastAt: now - day },
    };
    expect(sortCards(cards, "viewed", { c: now }, views, now).map((card) => card.folder)).toEqual(["b", "a", "c"]);
    expect(sortCards(cards, "viewed", { c: now, a: 1 }, {}, now).map((card) => card.folder)).toEqual(["c", "a", "b"]);
  });

  it("reads back only saved scores", () => {
    expect(parseViews({ a: { score: 1, at: 2, lastAt: 3 }, b: "x" })).toEqual({ a: { score: 1, at: 2, lastAt: 3 } });
    expect(parseViews(null)).toEqual({});
  });
});

describe("saved Library columns and pinch mode", () => {
  it("keeps a saved column count that is one of the choices", () => {
    expect(parseHomeColumns(2)).toBe(2);
    expect(parseHomeColumns(4)).toBe(4);
    expect(parseHomeColumns(6)).toBe(6);
  });

  it("falls back to 2 across for anything else", () => {
    for (const value of [undefined, null, 0, 3, 5, 8, "4", Number.NaN, {}]) expect(parseHomeColumns(value)).toBe(2);
  });

  it("keeps Fade when saved, and falls back to Live otherwise", () => {
    expect(parsePinchMode("fade")).toBe("fade");
    expect(parsePinchMode("live")).toBe("live");
    for (const value of [undefined, null, "", "Fade", "dynamic", 1, true]) expect(parsePinchMode(value)).toBe("live");
  });
});

describe("new albums", () => {
  const cardOf = (list: Listing, folder: string) => albumCards(list).find((card) => card.folder === folder)!;
  const at = (day: number) => Date.UTC(2025, 5, day, 12);

  it("marks nothing new before the phone has noted what it has seen", () => {
    expect(albumCards(listing()).some((card) => isNewAlbum(card, null))).toBe(false);
  });

  it("starts with every album seen, and an empty album is never new", () => {
    const list = listing();
    const seen = seenAlbums(albumCards(list));
    expect(albumCards(list).some((card) => isNewAlbum(card, seen))).toBe(false);
    expect(isNewAlbum(cardOf(list, "empty"), {})).toBe(false);
  });

  it("is new with a newer post, older posts filled in, or an album that wasn't there", () => {
    const list = listing();
    const seen = seenAlbums(albumCards(list));
    const newer = { ...list, files: [...list.files, file("a", 6)] };
    expect(isNewAlbum(cardOf(newer, "a"), seen)).toBe(true);
    expect(isNewAlbum(cardOf(newer, "b"), seen)).toBe(false);
    const older = { ...list, files: [...list.files, file("b", 1)] };
    expect(isNewAlbum(cardOf(older, "b"), seen)).toBe(true);
    const added = { ...list, accounts: [...list.accounts, account("c", 1)], files: [...list.files, file("c", 1)] };
    expect(isNewAlbum(cardOf(added, "c"), seen)).toBe(true);
  });

  it("goes by the newest post, so a new one shows even where more files were deleted", () => {
    const list = listing();
    const seen = seenAlbums(albumCards(list));
    // Two of "a"'s three deleted, one newer downloaded: fewer files than when it was seen.
    const swapped = { ...list, files: [...list.files.filter((f) => f !== list.files[0] && f !== list.files[2]), file("a", 7)] };
    expect(cardOf(swapped, "a").files).toBeLessThan(seen.a!.files);
    expect(isNewAlbum(cardOf(swapped, "a"), seen)).toBe(true);
  });

  it("isn't new when the newest post only got a later time", () => {
    // A name with no date goes by the file's time, which a rewrite on the PC can move.
    const undated = (mtime: number): OfflineIndexFile => ({ id: "u/Image/pic.jpg", account: "u", folder: "Image", filename: "pic.jpg", kind: "image", size: 1, mtime, v: "1" });
    const before: Listing = { version: "1", fetchedAt: 0, accounts: [{ ...account("u", 1), site: undefined }], files: [undated(1000)] };
    const seen = seenAlbums(albumCards(before));
    const touched = { ...before, files: [undated(9000)] };
    expect(isNewAlbum(cardOf(touched, "u"), seen)).toBe(false);
  });

  it("isn't new when files were only taken away, the newest included", () => {
    const list = listing();
    const seen = seenAlbums(albumCards(list));
    const fewer = { ...list, files: list.files.filter((f) => f !== list.files[4]) };
    expect(isNewAlbum(cardOf(fewer, "a"), seen)).toBe(false);
  });

  it("notes one album as it is now, and nothing for one the list doesn't have", () => {
    const list = listing();
    const newestKey = cardOf(list, "a").newestKey;
    expect(newestKey).toBeDefined();
    expect(seenAlbum(list, "a")).toEqual({ files: 3, newestAt: at(5), newestKey });
    expect(seenAlbum(list, "empty")).toEqual({ files: 0 });
    expect(seenAlbum(list, "gone")).toBeNull();
  });

  it("lets go of albums the list no longer has, and keeps the same object when it has them all", () => {
    const list = listing();
    const seen = seenAlbums(albumCards(list));
    expect(keepListedAlbums(seen, list)).toBe(seen);
    const kept = keepListedAlbums({ ...seen, gone: { files: 1 } }, list);
    expect(Object.keys(kept).sort()).toEqual(["a", "b", "empty"]);
  });

  it("moves a renamed album's entry, and leaves the record alone otherwise", () => {
    const seen = { a: { files: 3 }, b: { files: 2 } };
    expect(renamedEntry(seen, "a", "z")).toEqual({ b: { files: 2 }, z: { files: 3 } });
    expect(renamedEntry(seen, "x", "z")).toBe(seen);
    expect(renamedEntry(seen, "a", "a")).toBe(seen);
  });

  it("reads back what was saved and drops what it can't read", () => {
    expect(parseSeenAlbums(undefined)).toBeNull();
    expect(parseSeenAlbums([])).toBeNull();
    expect(parseSeenAlbums({ a: { files: 2, newestAt: 5, newestKey: "p" }, b: { files: "2" }, c: null, d: { files: 0, newestAt: "x" } })).toEqual({
      a: { files: 2, newestAt: 5, newestKey: "p" },
      d: { files: 0 },
    });
  });
});
