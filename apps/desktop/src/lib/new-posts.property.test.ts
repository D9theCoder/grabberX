import { describe } from "vitest";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import { fc, holds } from "@grabberx/shared/testing/property";
import { newerPosts } from "./new-posts";

const times = fc.array(fc.integer({ min: 1, max: 1000 }), { maxLength: 12 });
const listed = (added: number[], from = 0) => ({
  groups: [{ site: "x" as const, items: added.map((addedAt, n) => ({ path: `Image/${from + n}.jpg`, name: `${from + n}.jpg`, addedAt, mtimeMs: addedAt }) as GalleryItem) }],
});

describe("new posts that came in while New is open", () => {
  holds("only what was added after everything on the screen counts", [times, times], (shown, later) => {
    const latest = listed([...shown, ...later]);
    return newerPosts(listed(shown), latest) === later.filter((at) => at > Math.max(0, ...shown)).length && newerPosts(latest, latest) === 0;
  });

  holds("a post counts once, however many files it has", [fc.integer({ min: 1, max: 9 })], (files) => {
    const items = Array.from({ length: files }, (_, n) => ({ path: `Image/1866000000000000000_${n + 1}.jpg`, name: `1866000000000000000_${n + 1}.jpg`, addedAt: 5, mtimeMs: 5 }) as GalleryItem);
    return newerPosts(listed([1]), { groups: [{ site: "x", items }] }) === 1;
  });
});
