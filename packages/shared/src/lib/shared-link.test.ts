import { describe, expect, it } from "vitest";
import { findSharedLink, isPostLinkRun, postFolderOf, readSharedLink } from "./shared-link";

describe("readSharedLink", () => {
  it("reads an X post and the account behind it, dropping the tracking", () => {
    expect(readSharedLink("https://x.com/someone/status/1800000000000000001?s=20&t=abc")).toEqual({
      url: "https://x.com/someone/status/1800000000000000001",
      name: "x",
      account: { site: "x", input: "someone" },
      post: { url: "https://x.com/someone/status/1800000000000000001", id: "1800000000000000001" },
    });
    expect(readSharedLink("https://mobile.twitter.com/someone/status/12/photo/1")?.post?.id).toBe("12");
  });

  it("takes an X post without a handle as a link of its own", () => {
    const link = readSharedLink("https://x.com/i/web/status/1800000000000000001")!;
    expect(link.account).toBeNull();
    expect(link.post).toEqual({ url: "https://x.com/i/status/1800000000000000001", id: null });
    expect(postFolderOf(link)).toBe("x_posts");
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
    "https://vm.tiktok.com/ZMabc/",
    "https://vt.tiktok.com/ZSabc/",
    "https://www.pixiv.net/en/artworks/12345678",
    "https://www.reddit.com/r/pics/comments/abc/title/",
    "https://www.reddit.com/r/pics/s/abc",
    "https://redd.it/abc",
    "https://bsky.app/profile/name.bsky.social/post/3abc",
  ])("reads the post %s", (raw) => {
    expect(readSharedLink(raw)?.post).toBeTruthy();
  });

  it.each(["https://x.com/home", "https://www.instagram.com/explore/", "https://www.reddit.com/r/pics/"])("finds no account in %s", (raw) => {
    expect(readSharedLink(raw)).toMatchObject({ account: null, post: null });
  });

  it("keeps another site's link as it is", () => {
    expect(readSharedLink("https://example.com/a?b=1")).toEqual({ url: "https://example.com/a?b=1", name: null, account: null, post: null });
  });

  it.each(["someone", "name.bsky.social"])("is null for %s, which is not a link", (raw) => {
    expect(readSharedLink(raw)).toBeNull();
  });
});

describe("findSharedLink", () => {
  it("picks the post out of the words an app puts around it", () => {
    expect(findSharedLink("See https://example.com and this post (https://x.com/someone/status/12?s=20).")?.post?.id).toBe("12");
    expect(findSharedLink("no link here")).toBeNull();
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

describe("isPostLinkRun", () => {
  it("is true only for one post's address run as a link", () => {
    expect(isPostLinkRun({ site: "url", account: "https://www.instagram.com/p/abc/" })).toBe(true);
    expect(isPostLinkRun({ site: "url", account: "https://www.tiktok.com/@some.one" })).toBe(false);
    expect(isPostLinkRun({ site: "x", account: "someone" })).toBe(false);
  });
});
