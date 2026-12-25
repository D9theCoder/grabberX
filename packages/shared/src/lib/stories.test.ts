import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { jobSpec } from "@grabberx/shared/testing/arbitraries";
import { accountSections, viewerFiles } from "../gallery/sections";
import { coverChoices, GALLERY_FILTERS, itemsInView, STORY_VIEWS, storyViewOf, toPosts } from "./gallery";
import type { GalleryItem } from "./gallery";
import { endMessage } from "./run-copy";
import { CONTENT, SITE_IDS, STORY_UPDATES } from "./spec";
import type { Run } from "./spec";
import { parseJobSpec } from "./spec-schema";
import { choiceOf, chosenContent, contentFor, contentOf, isStoryPath, toggled, updateContent, withContent, withUpdateContent } from "./stories";

const content = fc.subarray([...CONTENT], { minLength: 1 });

describe("what a download takes", () => {
  holds("it is written one way, so a download of posts looks as it did before stories", [jobSpec, fc.shuffledSubarray([...CONTENT], { minLength: 1 })], (spec, kinds) => {
    const made = withContent(spec, kinds);
    return JSON.stringify(contentOf(made)) === JSON.stringify(CONTENT.filter((kind) => kinds.includes(kind))) && ("content" in made) === (kinds.join() !== "posts");
  });

  holds("an update keeps what was chosen beside what the setting made of it, also through the PC's own reading of it", [jobSpec, content, content], (spec, kinds, chosen) => {
    const [taken, choice] = [contentFor(spec.site, kinds), contentFor(spec.site, chosen)];
    const update = withUpdateContent(spec, taken, choice);
    const read = parseJobSpec({ ...update, postId: undefined });
    return choiceOf(update).join() === choice.join() && contentOf(update).join() === taken.join() && (!read.ok || JSON.stringify(choiceOf(read.data)) === JSON.stringify(choice)) && withContent(update, taken).ownContent === undefined;
  });
  holds("whatever the setting was for a while, going back to As downloaded gives what was chosen", [jobSpec, content, fc.array(fc.constantFrom(...STORY_UPDATES), { maxLength: 6 })], (first, kinds, settings) => {
    const chosen = contentFor(first.site, kinds);
    const runs = [withContent(first, chosen)];
    for (const setting of settings) {
      const choice = chosenContent(runs);
      const taken = updateContent(first.site, choice, setting);
      if (taken.length > 0) runs.unshift(withUpdateContent(first, taken, choice));
    }
    return updateContent(first.site, chosenContent(runs), "account").join() === chosen.join();
  });
  holds("the PC accepts what the form sends, and refuses stories of a site that has none", [jobSpec], (spec) => {
    const { dateFrom: _from, dateTo: _to, ...whole } = spec;
    const none = whole.site === "x" || whole.site === "url";
    return parseJobSpec(whole).ok === parseJobSpec(withContent(whole, ["posts"])).ok && (!none || !parseJobSpec({ ...whole, content: ["stories"] }).ok);
  });

  holds("the form never ends up with nothing to download", [fc.constantFrom(...SITE_IDS), content, fc.constantFrom(...CONTENT), fc.boolean()], (site, kinds, kind, on) =>
    toggled(kinds, kind, on).length > 0 && contentFor(site, toggled(kinds, kind, on)).length > 0);

  holds("an update never adds posts or highlights nobody asked for, and Never leaves the stories out", [fc.constantFrom(...SITE_IDS), content, fc.constantFrom(...STORY_UPDATES)], (site, kinds, setting) => {
    const taken = updateContent(site, contentFor(site, kinds), setting);
    const before = contentFor(site, kinds);
    return taken.every((kind) => before.includes(kind) || (kind === "stories" && setting === "always")) && (setting !== "never" || taken.every((kind) => kind === "posts"));
  });
});

describe("stories in the gallery", () => {
  const item = (path: string): GalleryItem => ({ path, name: path.split("/").at(-1)!, size: 1, mtimeMs: 1, addedAt: 1, kind: "image" });
  const items = ["Image/3400000000000000001.jpg", "Stories/3400000000000000002.jpg", "stories.jpg", "Image/Stories/1.jpg"].map(item);

  it("are the files of the Stories folder, dated by their names like posts", () => {
    expect(itemsInView(items, "stories").map(({ path }) => path)).toEqual(["Stories/3400000000000000002.jpg"]);
    expect(toPosts(items, "instagram")[1]!.postedAt).toBeGreaterThan(Date.UTC(2020, 0, 1));
  });

  const path = fc.tuple(fc.constantFrom("Image", "Video", "Stories", "stories", "Image/2025", "Stories/2025", ""), fc.integer({ min: 1, max: 40 })).map(([folder, n]) => `${folder ? `${folder}/` : ""}34000000000000000${10 + n}.jpg`);
  const album = fc.uniqueArray(path, { maxLength: 12 }).map((paths) => paths.map(item));
  const site = fc.constantFrom(undefined, ...SITE_IDS);
  const chosen = fc.constantFrom(null, ...STORY_VIEWS.map(({ value }) => value));
  const viewOf = (files: GalleryItem[], from: Parameters<typeof storyViewOf>[1], choice: Parameters<typeof storyViewOf>[2]) =>
    storyViewOf({ posts: files.some((file) => !isStoryPath(file.path)), stories: files.some((file) => isStoryPath(file.path)) }, from, choice);

  holds("an album with files never opens empty, whatever was chosen before its last post or story went", [album, site, chosen], (files, from, choice) =>
    itemsInView(files, viewOf(files, from, choice).view).length > 0 || files.length === 0);

  holds("only an album of a site with stories starts without them, and it offers to show them", [album, site], (files, from) => {
    const { offered, view } = viewOf(files, from, null);
    return itemsInView(files, view).length === files.length || (offered && view === "posts" && (from === "instagram" || from === "tiktok"));
  });

  holds("a cover is a file the album opens on, and only an empty album has none", [album, site], (files, from) => {
    const cover = coverChoices(files, from, (file) => file.path)[0];
    return cover === undefined ? files.length === 0 : cover === itemsInView(files, viewOf(files, from, null).view)[0];
  });

  holds("posts and stories are the whole album between them, and the viewer goes through what the grid shows", [album, site, fc.constantFrom(...GALLERY_FILTERS), fc.boolean()], (files, from, { value: filter }, grouped) => {
    const shown = (stories: "posts" | "all" | "stories") =>
      viewerFiles(accountSections({ account: "a", site: from, items: files, filter, stories, sort: "newest", favorites: new Set(), seenAt: 0, grouped })).map((file) => file.item.path);
    const [posts, stories, all] = [shown("posts"), shown("stories"), shown("all")];
    return stories.every(isStoryPath) && !posts.some(isStoryPath) && [...posts, ...stories].sort().join() === [...all].sort().join();
  });
});

describe("what a run says about stories", () => {
  const run = (patch: Partial<Run>, kinds: Run["spec"]["content"], browser: "firefox" | "none" = "firefox"): Run => ({
    id: "r",
    spec: { site: "instagram", account: "a", content: kinds, media: "all", layout: { kind: "byType" }, simulate: false, advanced: { imageSize: "orig", retweets: false, replies: true, writeMetadata: false, noSkip: false, cookies: { browser } } },
    steps: [], status: "done", stepIndex: 0, counts: { saved: 0, skipped: 0, failed: 0 }, ...patch,
  });

  it("names the missing sign-in, also when the posts were saved", () => {
    const saved = { counts: { saved: 3, skipped: 0, failed: 0 } };
    expect(endMessage(run({ ...saved, storyError: "auth" }, ["stories", "posts"]), "")).toMatchObject({ tone: "danger", text: expect.stringMatching(/not the stories.*signed in.*instagram\.com/) });
    expect(endMessage(run({ ...saved, storyError: "unknown" }, ["stories"]), "")!.text).toMatch(/^Not all stories could be read/);
    expect(endMessage(run(saved, ["stories", "posts"]), "")).toBeNull();
    expect(endMessage(run({}, ["stories"], "none"), "")!.text).toMatch(/signed in/);
    expect(endMessage(run({}, ["stories", "highlights"]), "")!.text).toMatch(/^No new stories and highlights\./);
    expect(endMessage(run({}, undefined), "")!.text).toMatch(/^Up to date/);
  });
});
