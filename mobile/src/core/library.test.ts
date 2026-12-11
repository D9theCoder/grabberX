import { describe, expect, it } from "vitest";
import { offlineFileId } from "@/lib/offline";
import type { OfflineIndexFile } from "@/lib/offline";
import { accountView, albumCards, favoritesView, gridRows, sortCards } from "./library";
import { withFavorites, withoutFiles } from "./listing";
import type { Listing } from "./listing";

/** An X post id made on the given day. */
const postId = (day: string) => ((BigInt(Date.parse(`${day}T12:00:00Z`)) - 1288834974657n) << 22n).toString();

function file(account: string, filename: string, over: Partial<OfflineIndexFile> = {}): OfflineIndexFile {
  return { id: offlineFileId(account, "Image", filename), account, folder: "Image", filename, kind: "image", size: 10, mtime: 0, v: "1", ...over };
}

const old = postId("2025-01-15");
const recent = postId("2025-03-15");

const listing: Listing = {
  version: "v",
  fetchedAt: 0,
  accounts: [
    { site: "x", folder: "beta", layout: "byType", imageCount: 3, videoCount: 0, totalBytes: 30 },
    { site: "x", folder: "alpha", layout: "byType", imageCount: 1, videoCount: 0, totalBytes: 100 },
    { folder: "empty", layout: "byType", imageCount: 0, videoCount: 0, totalBytes: 0 },
  ],
  files: [file("beta", `${old}_1.jpg`), file("beta", `${recent}_2.jpg`), file("beta", `${recent}_1.jpg`), file("alpha", `${old}_1.jpg`)],
};

describe("albumCards", () => {
  it("counts each account and covers it with the first file of its newest post", () => {
    const [beta, alpha, empty] = albumCards(listing);
    expect(beta).toMatchObject({ folder: "beta", files: 3, bytes: 30, cover: { filename: `${recent}_1.jpg` } });
    expect(alpha).toMatchObject({ files: 1 });
    expect(empty).toMatchObject({ files: 0, cover: undefined });
  });

  it("sorts by name, size, or when it was last opened here", () => {
    const cards = albumCards(listing);
    const names = (sort: "name" | "size" | "opened") => sortCards(cards, sort, { empty: 2, beta: 1 }).map((card) => card.folder);
    expect(names("name")).toEqual(["alpha", "beta", "empty"]);
    expect(names("size")).toEqual(["alpha", "beta", "empty"]);
    expect(names("opened")).toEqual(["empty", "beta", "alpha"]);
  });
});

describe("accountView", () => {
  it("shows one tile per post in month sections, newest first, and every file to the viewer", () => {
    const view = accountView(listing, "beta");
    expect(view.sections.map((section) => [section.title, section.tiles.length])).toEqual([
      ["March 2025", 1],
      ["January 2025", 1],
    ]);
    expect(view.files.map((entry) => [entry.item.name, entry.tile])).toEqual([
      [`${recent}_1.jpg`, 0],
      [`${recent}_2.jpg`, 0],
      [`${old}_1.jpg`, 1],
    ]);
    expect(view.files.every((entry) => view.source.has(entry.id))).toBe(true);
  });

  it("filters by kind and by favorite post, and can put the oldest first", () => {
    const video = file("beta", `${postId("2025-05-15")}_1.mp4`, { kind: "video" });
    const all = { ...listing, files: [...listing.files, video] };
    const names = (view: ReturnType<typeof accountView>) => view.files.map((entry) => entry.item.name);
    expect(names(accountView(all, "beta", { filter: "videos" }))).toEqual([video.filename]);
    expect(names(accountView(all, "beta", { filter: "photos" }))).toHaveLength(3);
    expect(names(accountView(all, "beta", { filter: "favorites" }))).toEqual([]);
    expect(names(accountView(withFavorites(all, "beta", [old], true), "beta", { filter: "favorites" }))).toEqual([`${old}_1.jpg`]);
    expect(names(accountView(all, "beta", { sort: "oldest" }))[0]).toBe(`${old}_1.jpg`);
  });
});

describe("gridRows", () => {
  it("puts a month title above rows of three and remembers where each tile is", () => {
    const files = Array.from({ length: 4 }, (_, i) => file("beta", `${(BigInt(recent) + BigInt(i)).toString()}_1.jpg`));
    const view = accountView({ ...listing, files: [...files, file("beta", `${old}_1.jpg`)] }, "beta");
    const grid = gridRows(view.sections, 3);
    expect(grid.rows.map((row) => (row.type === "month" ? row.title : row.tiles.length))).toEqual(["March 2025", 3, 1, "January 2025", 1]);
    expect(grid.sticky).toEqual([0, 3]);
    expect(grid.rowOfTile).toEqual([1, 1, 1, 2, 4]);
  });
});

describe("changes made on this phone", () => {
  it("adds and removes favorite posts of one account only", () => {
    const marked = withFavorites(listing, "beta", [old, recent], true);
    expect(marked.accounts[0]!.favorites).toEqual([old, recent]);
    expect(marked.accounts[1]!.favorites).toBeUndefined();
    expect(withFavorites(marked, "beta", [old], false).accounts[0]!.favorites).toEqual([recent]);
  });

  it("takes deleted files out of the list and its account's totals", () => {
    const next = withoutFiles(listing, new Set([listing.files[0]!.id]));
    expect(next.files).toHaveLength(3);
    expect(next.accounts[0]).toMatchObject({ imageCount: 2, videoCount: 0, totalBytes: 20 });
    expect(next.accounts[1]).toBe(listing.accounts[1]);
    expect(withoutFiles(listing, new Set(["nothing"]))).toBe(listing);
  });
});

describe("favoritesView", () => {
  it("lists each account's favorite posts under its name, accounts in order", () => {
    const file = (account: string, name: string) => ({
      id: `${account}/Image/${name}`,
      account,
      folder: "Image",
      filename: name,
      kind: "image" as const,
      size: 1,
      mtime: 0,
      v: "1",
    });
    const account = (folder: string, favorites: string[]) => ({ folder, imageCount: 2, videoCount: 0, totalBytes: 2, site: "x" as const, favorites });
    const listing = {
      version: "1",
      fetchedAt: 0,
      accounts: [account("beta", ["2000000000000000001"]), account("alpha", ["2000000000000000002"]), account("none", [])],
      files: [
        file("alpha", "2000000000000000002_1.jpg"),
        file("alpha", "2000000000000000002_2.jpg"),
        file("alpha", "2000000000000000003_1.jpg"),
        file("beta", "2000000000000000001_1.jpg"),
      ],
    } as Listing;
    const view = favoritesView(listing);
    expect(view.sections.map((section) => [section.title, section.tiles.length])).toEqual([
      ["alpha", 1],
      ["beta", 1],
    ]);
    expect(view.files.map((item) => item.id)).toEqual([
      "alpha/Image/2000000000000000002_1.jpg",
      "alpha/Image/2000000000000000002_2.jpg",
      "beta/Image/2000000000000000001_1.jpg",
    ]);
    expect(view.source.get(view.files[0]!.id)?.filename).toBe("2000000000000000002_1.jpg");
  });
});
