import { describe, expect, it } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { favoritesView } from "./favorites";
import type { Listing } from "./listing";
import { savedListingOf, savedOf } from "./saved";
import type { CachedCopy } from "./smooth-copies";

const file = (account: string, filename: string, kind: "image" | "video" = "image"): OfflineIndexFile => ({
  id: `${account}/${filename}`,
  account,
  folder: "",
  filename,
  kind,
  size: 100,
  mtime: 1,
  v: "1",
});
const files = [
  file("zoe", "1800000000000000001_1.jpg"),
  file("zoe", "1800000000000000001_2.mp4", "video"),
  file("zoe", "1800000000000000002_1.jpg"),
  file("Alice", "1800000000000000003_1.jpg"),
  file("bob", "1800000000000000004_1.jpg"),
];
const listing: Listing = {
  version: "1",
  fetchedAt: 0,
  accounts: ["zoe", "Alice", "bob"].map((folder) => ({ folder, site: "x" as const, layout: "byType" as const, imageCount: 0, videoCount: 0, totalBytes: 0 })),
  files,
};

describe("savedOf", () => {
  const here = new Map([
    [files[0]!.id, 40],
    [files[1]!.id, 60],
    [files[3]!.id, 0],
  ]);
  const saved = savedOf(listing, (entry) => here.get(entry.id) ?? null);

  it("counts only what is on the phone, at the size it takes there", () => {
    expect([saved.files, saved.bytes, saved.posts]).toEqual([3, 100, 2]);
    expect(saved.accounts.map(({ account, posts }) => [account, posts])).toEqual([["Alice", 1], ["zoe", 1]]);
  });

  it("is filtered, searched and arranged as favorites are", () => {
    expect(favoritesView(saved, { filter: "videos" }).files.map((entry) => entry.id)).toEqual([files[1]!.id]);
    expect(favoritesView(saved, { query: "ali" }).sections.map((section) => section.title)).toEqual(["Alice"]);
    expect(favoritesView(saved, { order: "month" }).files).toHaveLength(3);
  });

  it("is empty when nothing is saved", () => {
    expect(savedOf(listing, () => null)).toMatchObject({ accounts: [], posts: 0, files: 0, bytes: 0 });
  });
});

describe("savedListingOf", () => {
  it("filters accounts and files to saved media and includes cached smoothed videos", () => {
    const smoothExisting: CachedCopy = {
      id: "s1",
      account: "zoe",
      path: "1800000000000000001_2.mp4",
      version: "1",
      madeWith: "RIFE",
      bytes: 500,
      addedAt: 10,
    };
    const smoothOrphan: CachedCopy = {
      id: "s2",
      account: "carol",
      path: "Video/1800000000000000009_1.mp4",
      version: "2",
      madeWith: "RIFE",
      bytes: 700,
      addedAt: 20,
    };
    const res = savedListingOf(listing, (entry) => (entry.id === files[0]!.id ? 40 : null), [smoothExisting, smoothOrphan]);
    expect(res.listing.accounts.map((a) => [a.folder, a.imageCount, a.videoCount, a.totalBytes])).toEqual([
      ["carol", 0, 1, 700],
      ["zoe", 1, 1, 540],
    ]);
    expect(res.listing.files.map((f) => f.id)).toEqual([files[0]!.id, files[1]!.id, "carol/Video/1800000000000000009_1.mp4"]);
    expect(res.bytes).toBe(1240);
    expect(res.smoothed).toBe(2);
  });
});
