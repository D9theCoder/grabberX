import { describe, expect, it } from "vitest";
import { findSharedLink, postFolderOf, readSharedLink, storyOfLink } from "./shared-link";
import { followLink } from "./sites";

describe("readSharedLink", () => {
  it("picks the post out of the words around it, also one without a handle", () => {
    const link = readSharedLink("https://x.com/i/web/status/1800000000000000001")!;
    expect(link.account).toBeNull();
    expect(link.post).toEqual({ url: "https://x.com/i/status/1800000000000000001", id: null });
    expect(postFolderOf(link)).toBe("x_posts");

    expect(findSharedLink("See https://example.com and this post (https://x.com/someone/status/12?s=20).")?.post?.id).toBe("12");
    expect(findSharedLink("no link here")).toBeNull();
  });

  it.each([
    ["https://www.instagram.com/p/AbC123/?igsh=xyz", null],
    ["https://www.instagram.com/reel/AbC123/", null],
    ["https://www.instagram.com/some.one/reel/AbC123/", "some.one"],
    ["https://instagram.com/stories/some.one/3400000000000000000", "some.one"],
  ])("reads an Instagram post in %s", (raw, account) => {
    const link = readSharedLink(raw)!;
    expect(link.post?.url).not.toContain("?");
    expect(link.account?.input ?? null).toBe(account);
  });

  it.each([
    ["https://x.com/someone", "x", "someone"],
    ["https://www.instagram.com/some.one/?hl=en", "instagram", "some.one"],
    ["https://bsky.app/profile/name.bsky.social", "bluesky", "name.bsky.social"],
    ["https://www.pixiv.net/en/users/12345", "pixiv", "12345"],
    ["https://www.reddit.com/user/someone/", "reddit", "someone"],
    ["https://www.tiktok.com/@some.one?_t=1", "tiktok", "some.one"],
  ])("reads the profile %s", (raw, site, input) => {
    expect(readSharedLink(raw)).toMatchObject({ account: { site, input }, post: null });
  });

  it.each([
    "https://www.tiktok.com/@some.one/video/7300000000000000000",
    "https://vt.tiktok.com/ZSabc/",
    "https://www.reddit.com/r/pics/s/abc",
    "https://redd.it/abc",
  ])("reads the post %s", (raw) => {
    expect(readSharedLink(raw)?.post).toBeTruthy();
  });

  it.each(["https://x.com/home", "https://www.instagram.com/explore/", "https://www.reddit.com/r/pics/"])("finds no account in %s", (raw) => {
    expect(readSharedLink(raw)).toMatchObject({ account: null, post: null });
  });
});

describe("stories", () => {
  it.each([
    ["https://www.instagram.com/stories/some.one/", "instagram", ["stories"]],
    ["https://www.instagram.com/some.one/highlights/", "instagram", ["highlights"]],
    ["https://www.tiktok.com/@some.one/stories?lang=en", "tiktok", ["stories"]],
  ])("reads whose stories %s shows, on the form too", (raw, site, content) => {
    expect(readSharedLink(raw)).toMatchObject({ account: { site, input: "some.one", content }, post: null });
    expect(followLink("x", raw)).toEqual({ site, account: "some.one", content });
  });

  it.each([
    ["https://www.instagram.com/stories/some.one/3400000000000000000/", "stories"],
    ["https://www.instagram.com/stories/highlights/18000000000000000/", "highlights"],
    ["https://www.instagram.com/s/aGlnaGxpZ2h0OjE4?story_media_id=3400000000000000000&igsh=x", "highlights"],
    ["https://www.instagram.com/p/AbC123/", null],
    ["https://www.tiktok.com/@some.one/video/7300000000000000000", null],
  ])("knows one story from a post: %s", (raw, kind) => {
    const link = readSharedLink(raw)!;
    expect(storyOfLink({ site: "url", account: link.post!.url })).toBe(kind);
    expect(link.account?.content).toBeUndefined();
  });

  it("keeps which story of a highlight was shared, and drops the rest", () => {
    expect(readSharedLink("https://www.instagram.com/s/aGlnaGxpZ2h0OjE4?igsh=x&story_media_id=34")!.url).toBe("https://www.instagram.com/s/aGlnaGxpZ2h0OjE4?story_media_id=34");
  });

  it("still downloads a TikTok video, or someone's reposts, by its address", () => {
    for (const url of ["https://www.tiktok.com/@some.one/video/7300000000000000000", "https://www.tiktok.com/@some.one/reposts"]) {
      expect(followLink("x", url)).toEqual({ site: "url", account: url });
    }
  });
});

describe("postFolderOf", () => {
  it.each([
    ["https://www.instagram.com/some.one/p/abc/", "some.one"],
    ["https://www.instagram.com/p/abc/", "instagram_posts"],
    ["https://www.tiktok.com/@some.one/video/1", "some.one"],
    ["https://www.instagram.com/stories/some.one/3400000000000000000/", "some.one"],
    ["https://www.instagram.com/stories/highlights/18000000000000000/", "instagram_posts"],
    ["https://vm.tiktok.com/abc/", "tiktok_posts"],
  ])("puts %s in %s", (raw, folder) => {
    expect(postFolderOf(readSharedLink(raw)!)).toBe(folder);
  });
});
