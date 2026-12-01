import { describe, expect, it } from "vitest";
import { filterItems, groupByMonth, postKeyOf, sortPosts, toPosts } from "@/lib/gallery";
import type { GalleryItem } from "@/lib/gallery";

const SNOWFLAKE_EPOCH = 1288834974657;

function xName(date: Date, part = 1, extension = "jpg"): string {
  return `${BigInt(date.getTime() - SNOWFLAKE_EPOCH) << BigInt(22)}_${part}.${extension}`;
}

function item(path: string, extra: Partial<GalleryItem> = {}): GalleryItem {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const kind = name.endsWith(".mp4") ? "video" : "image";
  return { path, name, size: 1, mtimeMs: 0, addedAt: 0, kind, ...extra };
}

const march = new Date(2025, 2, 15, 12);
const april = new Date(2025, 3, 15, 12);

describe("postKeyOf", () => {
  it("uses the post id where the name carries one, else the path", () => {
    const name = xName(march);
    expect(postKeyOf(item(`Image/${name}`), "x")).toBe(name.split("_")[0]);
    expect(postKeyOf(item("Image/holiday.jpg"), "x")).toBe("Image/holiday.jpg");
    expect(postKeyOf(item(`Image/${name}`), "reddit")).toBe(`Image/${name}`);
  });
});

describe("toPosts", () => {
  it("stacks the files of one post across folders, in numeric order", () => {
    const posts = toPosts(
      [item(`Image/2025/${xName(march, 10)}`), item(`Video/${xName(march, 3, "mp4")}`), item(`Image/${xName(march, 2)}`)],
      "x",
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]!.items.map((file) => file.name)).toEqual([xName(march, 2), xName(march, 3, "mp4"), xName(march, 10)]);
    expect(posts[0]!.postedAt).toBe(march.getTime());
  });

  it("dates a post without an id by its newest modified time", () => {
    const posts = toPosts([item("a.jpg", { mtimeMs: 5 }), item("b.jpg", { mtimeMs: 9 })], "x");
    expect(posts.map((post) => post.postedAt)).toEqual([5, 9]);
  });
});

describe("sortPosts", () => {
  const posts = toPosts([item(xName(march)), item(xName(april))], "x");

  it("orders by date in either direction without changing the input", () => {
    expect(sortPosts(posts, "newest").map((post) => post.postedAt)).toEqual([april.getTime(), march.getTime()]);
    expect(sortPosts(posts, "oldest").map((post) => post.postedAt)).toEqual([march.getTime(), april.getTime()]);
    expect(posts[0]!.postedAt).toBe(march.getTime());
  });
});

describe("filterItems", () => {
  const photo = item(`Image/${xName(march)}`);
  const video = item(`Video/${xName(april, 1, "mp4")}`);

  it("filters by kind and by favorite post", () => {
    expect(filterItems([photo, video], "all", new Set())).toEqual([photo, video]);
    expect(filterItems([photo, video], "photos", new Set())).toEqual([photo]);
    expect(filterItems([photo, video], "videos", new Set())).toEqual([video]);
    expect(filterItems([photo, video], "favorites", new Set([postKeyOf(video, "x")]), "x")).toEqual([video]);
  });
});

describe("groupByMonth", () => {
  it("makes one section per month, in the order of the sorted posts", () => {
    const posts = sortPosts(
      toPosts([item(xName(march)), item(xName(april)), item(xName(new Date(2025, 2, 16, 12)))], "x"),
      "newest",
    );
    const sections = groupByMonth(posts);
    expect(sections.map((section) => [section.key, section.year, section.month, section.posts.length])).toEqual([
      ["2025-04", 2025, 4, 1],
      ["2025-03", 2025, 3, 2],
    ]);
  });
});
