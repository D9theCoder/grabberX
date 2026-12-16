import { describe, expect, it } from "vitest";
import type { OfflineIndexAccount, OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { favoritesOf, favoritesView, postKeysByAccount } from "./favorites";
import { gridRows } from "./library";
import type { Listing } from "./listing";

const idOf = (month: number, day: number) => ((BigInt(Date.UTC(2025, month, day, 12)) - 1288834974657n) << 22n).toString();

function file(account: string, post: string, part = 1, kind: "image" | "video" = "image"): OfflineIndexFile {
  const filename = `${post}_${part}.${kind === "image" ? "jpg" : "mp4"}`;
  return { id: `${account}/${filename}`, account, folder: "", filename, kind, size: 1, mtime: 0, v: "1" };
}

const may = idOf(4, 10);
const june = idOf(5, 10);
const july = idOf(6, 10);

function listing(): Listing {
  const account = (folder: string, favorites?: string[]): OfflineIndexAccount => ({
    site: "x",
    folder,
    layout: "flat",
    imageCount: 0,
    videoCount: 0,
    totalBytes: 0,
    ...(favorites ? { favorites } : {}),
  });
  return {
    version: "1",
    fetchedAt: 0,
    // `zoe` has a star on a post whose files are gone.
    accounts: [account("zoe", [may]), account("Bea", [may, july]), account("ann", [june]), account("none")],
    files: [
      file("Bea", may, 1),
      file("Bea", may, 2, "video"),
      file("Bea", june),
      file("Bea", july),
      file("ann", june, 1, "video"),
      file("none", may),
    ],
  };
}

const titles = (view: { sections: { title: string }[] }) => view.sections.map((section) => section.title);
const shown = (view: { files: { account: string; postKey: string }[] }) => view.files.map(({ account, postKey }) => `${account} ${postKey}`);

describe("favoritesOf", () => {
  it("finds the favorite posts' files, for accounts that still have one", () => {
    const favorites = favoritesOf(listing());
    expect(favorites.accounts.map(({ account, posts }) => [account, posts])).toEqual([
      ["ann", 1],
      ["Bea", 2],
    ]);
    expect(favorites.posts).toBe(3);
    expect(favorites.source.size).toBe(4);
  });
});

describe("favoritesView", () => {
  const favorites = favoritesOf(listing());

  it("has a section for each account by name, newest first", () => {
    const view = favoritesView(favorites);
    expect(titles(view)).toEqual(["ann", "Bea"]);
    expect(shown(view)).toEqual([`ann ${june}`, `Bea ${july}`, `Bea ${may}`, `Bea ${may}`]);
    expect(view.posts).toBe(3);
  });

  it("orders accounts by how many favorites they show", () => {
    expect(titles(favoritesView(favorites, { order: "count" }))).toEqual(["Bea", "ann"]);
    // One each once only videos are shown, so the names decide.
    expect(titles(favoritesView(favorites, { order: "count", filter: "videos" }))).toEqual(["ann", "Bea"]);
  });

  it("puts every account's favorites together by month, either way round", () => {
    const view = favoritesView(favorites, { order: "month" });
    expect(titles(view)).toEqual(["July 2025", "June 2025", "May 2025"]);
    expect(view.sections.map(({ tiles }) => tiles.map((tile) => tile.account))).toEqual([["Bea"], ["ann"], ["Bea"]]);
    expect(titles(favoritesView(favorites, { order: "month", sort: "oldest" }))).toEqual(["May 2025", "June 2025", "July 2025"]);
  });

  it("shows only the files of the kind asked for", () => {
    const view = favoritesView(favorites, { filter: "videos" });
    expect(view.files.map((entry) => entry.item.kind)).toEqual(["video", "video"]);
    expect(view.posts).toBe(2);
  });

  it("finds accounts by part of their name in any case", () => {
    expect(titles(favoritesView(favorites, { query: " BE " }))).toEqual(["Bea"]);
    expect(favoritesView(favorites, { query: "nobody" }).posts).toBe(0);
  });

  it("gives every file a tile with grouping off, and still counts posts", () => {
    for (const order of ["name", "month"] as const) {
      const view = favoritesView(favorites, { grouped: false, order });
      expect(view.sections.flatMap((section) => section.tiles).length).toBe(4);
      expect(view.posts).toBe(3);
    }
  });

  it("counts a post two accounts hold twice in its month", () => {
    const both = listing();
    both.accounts[3]!.favorites = [may];
    const { rows } = gridRows(favoritesView(favoritesOf(both), { order: "month" }).sections, 3);
    expect(rows.flatMap((row) => (row.type === "month" ? [[row.title, row.posts]] : []))).toContainEqual(["May 2025", 2]);
  });
});

describe("postKeysByAccount", () => {
  it("names each post once, under its account", () => {
    const tiles = favoritesView(favoritesOf(listing()), { grouped: false }).sections.flatMap((section) => section.tiles);
    expect(postKeysByAccount(tiles)).toEqual(
      new Map([
        ["ann", [june]],
        ["Bea", [july, may]],
      ]),
    );
  });
});
