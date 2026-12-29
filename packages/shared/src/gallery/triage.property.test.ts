import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { isNewPost } from "../lib/gallery";
import type { GalleryItem, GalleryPost } from "../lib/gallery";
import { timeSections } from "./sections";
import type { GridTile } from "./sections";
import { settledPosts, tally } from "./triage";

const file = fc.record({ account: fc.constantFrom("alice", "bob"), postKey: fc.constantFrom("1", "2", "3", "constructor") });
const idOf = (each: { account: string; postKey: string }) => `${each.account}/${each.postKey}`;

describe("quick sort", () => {
  holds("a post is told of once all its files are decided, and never one that Undo can still reach", [fc.array(file, { maxLength: 30 }), fc.nat(35), fc.nat(6)], (files, decided, open) => {
    const told = new Set(settledPosts(files, decided, open).flatMap(({ account, keys }) => keys.map((postKey) => idOf({ account, postKey }))));
    const settled = files.slice(0, Math.max(0, Math.min(files.length, decided - open)));
    const left = files.slice(settled.length);
    for (const each of left) expect(told.has(idOf(each))).toBe(false);
    for (const each of settled) expect(told.has(idOf(each))).toBe(!left.some((other) => idOf(other) === idOf(each)));
  });
  holds("the tally counts every decision once", [fc.array(fc.constantFrom("keep" as const, "favorite" as const, "album" as const, "delete" as const), { maxLength: 20 })], (verdicts) => {
    const words = tally(verdicts.map((verdict) => ({ verdict })));
    expect([...words.matchAll(/\d+/g)].reduce((sum, [count]) => sum + Number(count), 0)).toBe(verdicts.length);
  });
});

const item = (addedAt: number, path: string): GalleryItem => ({ path, name: path, size: 1, mtimeMs: 0, addedAt, kind: "image" });
const HOUR = 3_600_000;
const now = new Date(2026, 11, 29, 15).getTime();

describe("new posts", () => {
  holds("a post is new exactly while a file of it came after it was last seen", [fc.array(fc.nat(100), { minLength: 1, maxLength: 4 }), fc.nat(100), fc.option(fc.nat(100), { nil: undefined }), fc.constantFrom("1", "constructor", "__proto__")], (added, seenAt, own, key) => {
    const post = { key, items: added.map((at, index) => item(at, `${index}.jpg`)) };
    const seenPosts = own === undefined ? undefined : Object.fromEntries([[key, own]]);
    expect(isNewPost(post, { seenAt, seenPosts })).toBe(Math.max(...added) > Math.max(seenAt, own ?? 0));
  });
  holds("sections by date hold every tile once, newest first", [fc.array(fc.record({ account: fc.constantFrom("alice", "bob"), hours: fc.integer({ min: -30, max: 24 * 400 }) }), { maxLength: 40 })], (made) => {
    const tiles = made.map(({ account, hours }, index): GridTile => ({ account, post: { key: String(index), items: [item(1, `${index}.jpg`)], postedAt: now - hours * HOUR } satisfies GalleryPost }));
    const shown = timeSections(tiles, now).flatMap((section) => section.tiles);
    expect(new Set(shown)).toEqual(new Set(tiles));
    expect(shown.length).toBe(tiles.length);
    shown.forEach((tile, index) => index > 0 && expect(tile.post.postedAt).toBeLessThanOrEqual(shown[index - 1]!.post.postedAt));
    const titles = timeSections(tiles, now).map(({ id }) => id);
    expect(new Set(titles).size).toBe(titles.length);
  });
});
