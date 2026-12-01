import { describe, expect, it } from "vitest";
import {
  accountSections,
  favoriteSections,
  layoutSections,
  monthAt,
  pruneSections,
  resumePointFor,
  toggleIds,
  viewerFiles,
} from "@/components/gallery/sections";
import type { GalleryItem } from "@/lib/gallery";

function item(path: string, mtimeMs: number, addedAt = 0): GalleryItem {
  return { path, name: path.slice(path.lastIndexOf("/") + 1), size: 1, mtimeMs, addedAt, kind: "image" };
}

const march = new Date(2025, 2, 15, 12).getTime();
const april = new Date(2025, 3, 15, 12).getTime();
// Two files of one Pixiv work stack into one post.
const items = [item("Image/11111_p0.jpg", march), item("Image/11111_p1.jpg", march), item("22222_p0.jpg", april, 50)];
const base = { account: "acct", site: "pixiv", items, filter: "all", sort: "newest", favorites: new Set<string>(), seenAt: 100 } as const;

describe("accountSections", () => {
  it("makes month sections, newest first", () => {
    expect(accountSections(base).map((section) => section.title)).toEqual(["April 2025", "March 2025"]);
  });

  it("puts files added after the seen mark first and does not repeat them", () => {
    const sections = accountSections({ ...base, seenAt: 10 });
    expect(sections.map((section) => section.id)).toEqual(["new", "2025-03"]);
    expect(sections.flatMap((section) => section.tiles)).toHaveLength(2);
  });

  it("has no new section when sorted oldest first or filtered", () => {
    expect(accountSections({ ...base, seenAt: 10, sort: "oldest" }).map((section) => section.id)).toEqual(["2025-03", "2025-04"]);
    expect(accountSections({ ...base, seenAt: 10, filter: "photos" }).some((section) => section.isNew)).toBe(false);
  });

  it("keeps only favorite posts under Favorites", () => {
    const sections = accountSections({ ...base, filter: "favorites", favorites: new Set(["11111"]) });
    expect(viewerFiles(sections).map((file) => file.id)).toEqual(["acct/Image/11111_p0.jpg", "acct/Image/11111_p1.jpg"]);
  });
});

describe("viewerFiles", () => {
  it("walks the grid's order with a post's files together", () => {
    const files = viewerFiles(accountSections(base));
    expect(files.map((file) => [file.tile, file.part, file.parts])).toEqual([
      [0, 0, 1],
      [1, 0, 2],
      [1, 1, 2],
    ]);
  });
});

describe("favoriteSections", () => {
  const group = { account: "acct", site: "pixiv", items, meta: { dimensions: {}, durations: {} }, resume: {} } as const;

  it("drops posts, then accounts, that lost their star", () => {
    expect(favoriteSections([{ ...group, items: [...items] }], new Set(["acct/22222"]))[0]!.tiles).toHaveLength(1);
    expect(favoriteSections([{ ...group, items: [...items] }], new Set())).toEqual([]);
  });
});

describe("pruneSections", () => {
  it("drops deleted files, then empty posts and sections", () => {
    const left = pruneSections(accountSections(base), new Set(["acct/22222_p0.jpg", "acct/Image/11111_p0.jpg"]));
    expect(left.map((section) => section.id)).toEqual(["2025-03"]);
    expect(viewerFiles(left).map((file) => file.item.name)).toEqual(["11111_p1.jpg"]);
  });
});

describe("layoutSections", () => {
  const options = { aspectOf: () => 1, width: 400, rowHeight: 100, gap: 4, headerHeight: 30, sectionGap: 20 };

  it("numbers tiles across sections and stacks the sections below each other", () => {
    const layout = layoutSections(accountSections(base), options);
    expect(layout.rows.map((row) => [row.start, row.end, row.top])).toEqual([
      [0, 1, 30],
      [1, 2, 180],
    ]);
    expect(layout.blocks.map((block) => block.top)).toEqual([0, 150]);
    expect(layout.height).toBe(280);
  });

  it("draws nothing before the width is known", () => {
    expect(layoutSections(accountSections(base), { ...options, width: 0 })).toMatchObject({ rows: [], blocks: [], height: 0 });
  });

  it("reports the month covering an offset", () => {
    const { blocks } = layoutSections(accountSections(base), options);
    expect(monthAt(blocks, -50)).toBe("2025-04");
    expect(monthAt(blocks, 149)).toBe("2025-04");
    expect(monthAt(blocks, 150)).toBe("2025-03");
  });
});

describe("toggleIds", () => {
  it("adds the whole post unless all of it is selected already", () => {
    expect([...toggleIds(new Set(["a"]), ["a", "b"])]).toEqual(["a", "b"]);
    expect([...toggleIds(new Set(["a", "b", "c"]), ["a", "b"])]).toEqual(["c"]);
  });
});

describe("resumePointFor", () => {
  it("keeps nothing in the first 5 seconds, the last 5 percent or an unknown length", () => {
    expect(resumePointFor(4.9, 100)).toBeNull();
    expect(resumePointFor(95.5, 100)).toBeNull();
    expect(resumePointFor(10, Number.NaN)).toBeNull();
    expect(resumePointFor(10, 0)).toBeNull();
    expect(resumePointFor(50, 100)).toEqual({ position: 50, duration: 100 });
  });
});
