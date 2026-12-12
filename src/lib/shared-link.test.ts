import { describe, expect, it } from "vitest";
import { findSharedLink, isPostLinkRun, postFolderOf, readSharedLink } from "@/lib/shared-link";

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

  it("reads profiles", () => {
    expect(readSharedLink("https://x.com/someone")).toMatchObject({ account: { site: "x", input: "someone" }, post: null });
    expect(readSharedLink("https://www.instagram.com/some.one/?hl=en")?.account).toEqual({ site: "instagram", input: "some.one" });
    expect(readSharedLink("https://bsky.app/profile/name.bsky.social")?.account?.input).toBe("name.bsky.social");
    expect(readSharedLink("https://www.pixiv.net/en/users/12345")?.account).toEqual({ site: "pixiv", input: "12345" });
    expect(readSharedLink("https://www.reddit.com/user/someone/")?.account?.input).toBe("someone");
    expect(readSharedLink("https://www.tiktok.com/@some.one?_t=1")?.account).toEqual({
      site: "url",
      input: "https://www.tiktok.com/@some.one",
    });
  });

  it("reads posts of the other sites", () => {
    for (const raw of [
      "https://www.tiktok.com/@some.one/video/7300000000000000000",
      "https://vm.tiktok.com/ZMabc/",
      "https://vt.tiktok.com/ZSabc/",
      "https://www.pixiv.net/en/artworks/12345678",
      "https://www.reddit.com/r/pics/comments/abc/title/",
      "https://www.reddit.com/r/pics/s/abc",
      "https://redd.it/abc",
      "https://bsky.app/profile/name.bsky.social/post/3abc",
    ]) {
      expect(readSharedLink(raw)?.post, raw).toBeTruthy();
    }
  });

  it("finds no account in pages that are not profiles", () => {
    for (const raw of ["https://x.com/home", "https://www.instagram.com/explore/", "https://www.reddit.com/r/pics/"]) {
      expect(readSharedLink(raw), raw).toMatchObject({ account: null, post: null });
    }
  });

  it("keeps another site's link as it is", () => {
    expect(readSharedLink("https://example.com/a?b=1")).toEqual({
      url: "https://example.com/a?b=1",
      name: null,
      account: null,
      post: null,
    });
  });

  it("is null for what is not a link", () => {
    expect(readSharedLink("someone")).toBeNull();
    expect(readSharedLink("name.bsky.social")).toBeNull();
  });
});

describe("findSharedLink", () => {
  it("picks the post out of the words an app puts around it", () => {
    const link = findSharedLink("See https://example.com and this post (https://x.com/someone/status/12?s=20).");
    expect(link?.post?.id).toBe("12");
  });

  it("is null without a link", () => {
    expect(findSharedLink("no link here")).toBeNull();
  });
});

describe("postFolderOf", () => {
  it("uses the account's folder, else the site's", () => {
    expect(postFolderOf(readSharedLink("https://www.instagram.com/some.one/p/abc/")!)).toBe("some.one");
    expect(postFolderOf(readSharedLink("https://www.instagram.com/p/abc/")!)).toBe("instagram_posts");
    expect(postFolderOf(readSharedLink("https://www.tiktok.com/@some.one/video/1")!)).toBe("tiktok.com__some.one");
    expect(postFolderOf(readSharedLink("https://vm.tiktok.com/abc/")!)).toBe("tiktok_posts");
  });
});

describe("isPostLinkRun", () => {
  it("is true only for one post's address run as a link", () => {
    expect(isPostLinkRun({ site: "url", account: "https://www.instagram.com/p/abc/" })).toBe(true);
    expect(isPostLinkRun({ site: "url", account: "https://www.tiktok.com/@some.one" })).toBe(false);
    expect(isPostLinkRun({ site: "x", account: "someone" })).toBe(false);
  });
});
