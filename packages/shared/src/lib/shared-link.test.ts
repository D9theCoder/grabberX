import { describe, expect, it } from "vitest";
import { findSharedLink, postFolderOf, readSharedLink } from "./shared-link";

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
    ["https://www.tiktok.com/@some.one?_t=1", "url", "https://www.tiktok.com/@some.one"],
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

describe("postFolderOf", () => {
  it.each([
    ["https://www.instagram.com/some.one/p/abc/", "some.one"],
    ["https://www.instagram.com/p/abc/", "instagram_posts"],
    ["https://www.tiktok.com/@some.one/video/1", "tiktok.com__some.one"],
    ["https://vm.tiktok.com/abc/", "tiktok_posts"],
  ])("puts %s in %s", (raw, folder) => {
    expect(postFolderOf(readSharedLink(raw)!)).toBe(folder);
  });
});
