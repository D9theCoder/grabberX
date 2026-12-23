import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { galleryItems } from "@grabberx/shared/testing/arbitraries";
import { addAlbumPosts, ALBUM_NAME_MAX, albumName, removeAlbumPosts } from "../lib/albums";
import type { Album } from "../lib/albums";
import { filterItems, postKeyOf, sortPosts, splitPosts, toPosts } from "../lib/gallery";
import { decidePressMove, HOLD_TOLERANCE, startsHoldTimer } from "./hold-select";
import { centreOf, heldShift, justify, nearestInRow, rowOfIndex, tileAt, visibleRows } from "./layout";
import { accountSections, favoriteSections, fileIdOf, layoutSections, monthAt, NO_WEBSITE, pruneSections, resumePointFor, tileIds, toggleIds, viewerFiles } from "./sections";
import { DEFAULT_PREFS, parsePrefs, PLAYBACK_SPEEDS, skipTarget, speedIndex, tapRegion } from "./video-player";

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
const aspects = fc.array(fc.double({ min: 0.2, max: 5, noNaN: true }), { minLength: 1, maxLength: 60 });
const width = fc.integer({ min: 320, max: 2600 });
const target = fc.constantFrom(128, 196, 280);
const gap = fc.constantFrom(2, 4, 8);

describe("rows of tiles", () => {
  holds("every tile is in one row, in order, with its own shape, and each full row fills the width", [aspects, width, target, gap], (shapes, across, height, between) => {
    const rows = justify(shapes, across, height, between);
    return rows.every((row, at) => {
      const total = row.widths.reduce((sum, own) => sum + own, 0) + between * (row.widths.length - 1);
      return row.start === (rows[at - 1]?.end ?? 0) && row.end > row.start && row.height > 0 && row.height <= height + 0.01 &&
        row.widths.every((own, offset) => near(own / row.height, shapes[row.start + offset]!)) &&
        (at === rows.length - 1 ? total <= across + 0.01 : near(total, across) && near(rows[at + 1]!.top, row.top + row.height + between));
    }) && rows.at(-1)!.end === shapes.length;
  });

  holds("the tile found under a point is the tile drawn there, and any point outside finds the nearest edge", [aspects, width, gap, fc.nat(1e6), fc.integer({ min: -500, max: 90_000 }), fc.integer({ min: -500, max: 3000 })], (shapes, across, between, pick, y, x) => {
    const rows = justify(shapes, across, 196, between);
    const index = pick % shapes.length;
    const row = rowOfIndex(rows, index)!;
    const centre = centreOf(row, index, between);
    const any = tileAt(rows, x, y, between)!;
    return tileAt(rows, centre, row.top + row.height / 2, between) === index && nearestInRow(row, centre, between) === index && any >= 0 && any < shapes.length && tileAt([], x, y, between) === null;
  });

  holds("only rows near the window are drawn, and all of those", [aspects, width, fc.integer({ min: -200, max: 9000 }), fc.integer({ min: 0, max: 2000 })], (shapes, across, from, tall) => {
    const rows = justify(shapes, across, 196, 4);
    return visibleRows(rows, from, from + tall).map(({ start }) => start).join() === rows.filter((row) => row.top + row.height >= from && row.top <= from + tall).map(({ start }) => start).join();
  });

  holds("what the user looks at stays in place when files come or go around it", [fc.uniqueArray(fc.nat(99), { minLength: 1, maxLength: 40 }), fc.uniqueArray(fc.nat(99), { maxLength: 40 }), width, fc.nat(3000)], (beforeIds, extra, across, viewTop) => {
    const place = (ids: number[]) => ({ ids: ids.map(String), rows: justify(ids.map((id) => 0.5 + (id % 5) / 3), across, 196, 4) });
    const [before, after] = [place(beforeIds), place([...new Set([...extra, ...beforeIds.filter((id) => id % 3 !== 0)])].sort((a, b) => a - b))];
    const shift = heldShift(before, after, viewTop);
    const first = before.rows.findIndex((row) => row.top + row.height > viewTop);
    const kept = first < 0 ? undefined : before.ids.slice(before.rows[first]!.start).find((id) => after.ids.includes(id));
    if (kept === undefined) return shift === 0;
    const topOf = ({ rows, ids }: typeof before) => rowOfIndex(rows, ids.indexOf(kept))!.top;
    return near(topOf(after) - shift, topOf(before)) && heldShift(before, before, viewTop) === 0;
  }, { runs: 200 });
});

describe("an account's page", () => {
  const favoritesOf = (items: { name: string; path: string }[]) => new Set(items.filter((_, at) => at % 3 === 0).map((item) => postKeyOf(item, "x")));

  holds("every file that passes the filter is shown once, whatever the order, the grouping and what is new", [galleryItems(), fc.constantFrom("all" as const, "photos" as const, "videos" as const, "favorites" as const), fc.constantFrom("newest" as const, "oldest" as const), fc.boolean(), fc.nat(1000)], (items, filter, sort, grouped, seenAt) => {
    const favorites = favoritesOf(items);
    const sections = accountSections({ account: "a", site: "x", items, filter, sort, favorites, seenAt, grouped });
    const files = viewerFiles(sections);
    const tiles = sections.flatMap((section) => section.tiles);
    const times = sections.filter(({ isNew }) => !isNew).flatMap((section) => section.tiles.map((tile) => tile.post.postedAt));
    return (
      files.map(({ item }) => item.path).sort().join() === filterItems(items, filter, favorites, "x").map(({ path }) => path).sort().join() &&
      files.every((file) => tileIds(tiles[file.tile]!)[file.part] === file.id) &&
      times.every((time, at) => at === 0 || (sort === "newest" ? time <= times[at - 1]! : time >= times[at - 1]!)) &&
      new Set(sections.map(({ id }) => id)).size === sections.length
    );
  }, { runs: 200 });

  holds("Singles has one section for each website, in order of name and with the unknown ones last, and shows every file once in its own", [galleryItems(), fc.array(fc.constantFrom("b.example", "a.example", "c.example", "", null), { minLength: 40, maxLength: 40 }), fc.constantFrom("all" as const, "photos" as const, "videos" as const, "favorites" as const), fc.constantFrom("newest" as const, "oldest" as const), fc.boolean()], (items, from, filter, sort, grouped) => {
    // Null is a file that isn't in the list at all, "" one whose link had no website.
    const websites = Object.fromEntries(items.flatMap(({ path }, at) => (from[at % from.length] == null ? [] : [[path, from[at % from.length]!]])));
    const favorites = favoritesOf(items);
    const given = { account: "Singles", items, filter, sort, favorites, seenAt: 0, grouped };
    const sections = accountSections({ ...given, websites });
    if (!Object.values(websites).some(Boolean)) return JSON.stringify(sections) === JSON.stringify(accountSections(given));
    const titles = sections.map(({ title }) => title);
    const wanted = filterItems(items, filter, favorites);
    const times = (own: (typeof sections)[number]) => own.tiles.map(({ post }) => post.postedAt);
    return (
      titles.join() === [...[...new Set(wanted.flatMap(({ path }) => websites[path] || []))].sort(), ...(wanted.some(({ path }) => !websites[path]) ? [NO_WEBSITE] : [])].join() &&
      sections.every((section) => section.tiles.length > 0 && section.tiles.every(({ post }) => post.items.every(({ path }) => (websites[path] || NO_WEBSITE) === section.title)) &&
        times(section).every((time, at, all) => at === 0 || (sort === "newest" ? time <= all[at - 1]! : time >= all[at - 1]!))) &&
      viewerFiles(sections).map(({ item }) => item.path).sort().join() === wanted.map(({ path }) => path).sort().join() &&
      new Set(sections.map(({ id }) => id)).size === sections.length
    );
  }, { runs: 200 });

  holds("a post keeps its files, its key and its date when grouping is turned off", [galleryItems()], (items) => {
    const posts = sortPosts(toPosts(items, "x"), "newest");
    const apart = splitPosts(posts);
    return apart.length === items.length && apart.every(({ key, items: [item] }) => key === postKeyOf(item!, "x")) && new Set(apart.map(({ key }) => key)).size === posts.length &&
      sortPosts([...posts].reverse(), "newest").map(({ key }) => key).join() === posts.map(({ key }) => key).join();
  });

  holds("deleted files leave with their empty tiles and months, and nothing else does", [galleryItems(), fc.array(fc.boolean(), { minLength: 40, maxLength: 40 })], (items, gone) => {
    const removed = new Set(items.filter((_, at) => gone[at]).map(({ path }) => fileIdOf("a", path)));
    const left = pruneSections(accountSections({ account: "a", site: "x", items, filter: "all", sort: "newest", favorites: new Set(), seenAt: 0 }), removed);
    return viewerFiles(left).length === items.length - removed.size && left.every((section) => section.tiles.length > 0 && section.tiles.every((tile) => tile.post.items.length > 0 && tileIds(tile).every((id) => !removed.has(id))));
  });

  holds("Favorites shows the starred posts of each account and no account without one", [galleryItems(), fc.boolean()], (items, grouped) => {
    const favorites = new Set([...favoritesOf(items)].map((key) => fileIdOf("a", key)));
    const groups = ["a", "b"].map((account) => ({ account, site: "x" as const, items, meta: { dimensions: {}, durations: {} }, resume: {} }));
    const sections = favoriteSections(groups, favorites, grouped);
    return sections.length === (items.length > 0 ? 1 : 0) && viewerFiles(sections).every((file) => file.account === "a" && favorites.has(fileIdOf("a", file.postKey)));
  });

  holds("blocks follow each other without overlap, and the month named is the one on screen", [galleryItems(), width, fc.nat(4000)], (items, across, offset) => {
    const sections = accountSections({ account: "a", site: "x", items, filter: "all", sort: "newest", favorites: new Set(), seenAt: 1e6 });
    const { rows, blocks, tiles, height } = layoutSections(sections, { aspectOf: () => 1, width: across, rowHeight: 196, gap: 4, headerHeight: 40, sectionGap: 24 });
    const shown = blocks.filter(({ top }) => top <= offset).at(-1)?.section.id ?? null;
    return rows.every((row, at) => at === 0 || (row.top >= rows[at - 1]!.top + rows[at - 1]!.height && row.start === rows[at - 1]!.end)) &&
      (rows.at(-1)?.end ?? 0) === tiles.length && (rows.length === 0 || near(height, rows.at(-1)!.top + rows.at(-1)!.height)) && monthAt(blocks, offset) === shown;
  });

  holds("selecting a post takes all of its files, or lets all of them go", [fc.uniqueArray(fc.constantFrom("a", "b", "c", "d")), fc.uniqueArray(fc.constantFrom("a", "b", "c", "d"), { minLength: 1 })], (selected, ids) => {
    const next = toggleIds(new Set(selected), ids);
    const all = ids.every((id) => selected.includes(id));
    return ids.every((id) => next.has(id) !== all) && selected.filter((id) => !ids.includes(id)).every((id) => next.has(id));
  });
});

describe("albums", () => {
  const posts = fc.array(fc.record({ account: fc.constantFrom("Cats", "cats", "dogs"), key: fc.constantFrom("1", "2", "3") }), { maxLength: 12 });
  const keyOf = (account: string) => account.toLowerCase();
  holds("a post is in an album once, and taking it out takes only it", [posts, posts, posts], (first, more, out) => {
    const album: Album = { id: "abcdef", name: "A", createdAt: 1, posts: [] };
    const ids = () => album.posts.map(({ account, key }) => `${keyOf(account)}/${key}`);
    const added = addAlbumPosts(album, first, keyOf) + addAlbumPosts(album, more, keyOf);
    const before = ids();
    const removed = removeAlbumPosts(album, out, keyOf);
    const gone = new Set(out.map(({ account, key }) => `${keyOf(account)}/${key}`));
    return new Set(before).size === before.length && added === before.length && removed === before.length - album.posts.length && ids().join() === before.filter((id) => !gone.has(id)).join();
  });
  holds("a name is one line that fits, or it is refused", [fc.oneof(fc.string({ unit: "grapheme", maxLength: 80 }), fc.constantFrom("a\nb", "\t", "a".repeat(61)))], (raw) => {
    const result = albumName(raw);
    return result.ok ? result.name.length <= ALBUM_NAME_MAX && result.name !== "" && !/[\n\t]|^\s|\s$/.test(result.name) : raw.trim() === "" || raw.replace(/\s+/g, " ").trim().length > ALBUM_NAME_MAX;
  });
});

describe("presses and playback", () => {
  holds("a finger that scrolls never selects, and a changed click never starts a hold", [fc.boolean(), fc.constantFrom("touch", "mouse", "pen"), fc.integer({ min: -80, max: 80 }), fc.integer({ min: -80, max: 80 }), fc.tuple(fc.boolean(), fc.boolean(), fc.boolean())], (selecting, pointer, dx, dy, [shiftKey, ctrlKey, metaKey]) => {
    const move = decidePressMove(selecting, pointer, dx, dy);
    const upright = Math.abs(dy) > Math.abs(dx);
    return (pointer !== "touch" || move !== "drag" || (selecting && !upright)) && (Math.hypot(dx, dy) > HOLD_TOLERANCE || move !== "scroll") && startsHoldTimer(selecting, { shiftKey, ctrlKey, metaKey }) === !(selecting || shiftKey || ctrlKey || metaKey);
  });

  holds("a skip stays inside the video, and the sides of the picture mirror each other", [fc.double({ min: 0, max: 600, noNaN: true }), fc.option(fc.double({ min: 1, max: 600, noNaN: true }), { nil: NaN }), fc.integer({ min: -30, max: 30 }), fc.integer({ min: 1, max: 999 })], (current, duration, delta, x) => {
    const to = skipTarget(current, duration, delta);
    const mirror = { back: "forward", forward: "back", middle: "middle" }[tapRegion(x, 0, 1000)];
    return to >= 0 && (Number.isNaN(duration) || to <= duration) && tapRegion(1000 - x, 0, 1000) === mirror && tapRegion(x, 0, 0) === "middle";
  });

  holds("a video is resumed only where there is something left and something seen", [fc.double({ min: 0, max: 700 }), fc.double({ min: 0, max: 700 })], (position, duration) => {
    const point = resumePointFor(position, duration);
    return point === null ? !(position >= 5 && position <= duration * 0.95) : point.position >= 5 && point.position < point.duration;
  });

  holds("what the player stored never breaks it", [fc.oneof(fc.json(), fc.string(), fc.constantFrom('{"volume":9}', '{"volume":null}')), fc.double()], (raw, rate) => {
    const prefs = parsePrefs(raw);
    return prefs.volume >= 0 && prefs.volume <= 1 && Object.keys(prefs).sort().join() === Object.keys(DEFAULT_PREFS).sort().join() && PLAYBACK_SPEEDS[speedIndex(rate)] !== undefined && parsePrefs(null) === DEFAULT_PREFS;
  });
});
