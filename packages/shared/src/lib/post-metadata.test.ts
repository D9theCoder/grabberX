import { describe, expect, it } from "vitest";
import { metadataDate, plainCaption, postMetadataFromJson, postMetadataOf, postLinkLabel, readPostMetadata } from "./post-metadata";

describe("postMetadataOf", () => {
  it("reads an X post: text, UTC date and the post on x.com", () => {
    // Written as gallery-dl writes it: the id is a bare number too big for a JavaScript number.
    const json = '{"category": "twitter", "tweet_id": 1800000000000000001, "author": {"id": 99, "name": "someone"}, "content": "Hello &amp; welcome", "date": "2024-06-10 08:30:00"}';
    expect(postMetadataFromJson(json)).toEqual({
      caption: "Hello & welcome",
      postedAt: Date.UTC(2024, 5, 10, 8, 30, 0),
      url: "https://x.com/someone/status/1800000000000000001",
    });
  });

  it("strips Pixiv's HTML and keeps the title on top", () => {
    const data = { category: "pixiv", id: 123456, title: "Sky", caption: "Line one<br />Line <a href=\"x\">two</a>", date: "2023-01-02T03:04:05+09:00" };
    expect(postMetadataOf(data)).toEqual({
      caption: "Sky\n\nLine one\nLine two",
      postedAt: Date.parse("2023-01-02T03:04:05+09:00"),
      url: "https://www.pixiv.net/artworks/123456",
    });
  });

  it("takes Instagram's own post link and Reddit's permalink", () => {
    expect(postMetadataOf({ category: "instagram", post_url: "https://www.instagram.com/p/ABC/", description: "hi" })?.url).toBe(
      "https://www.instagram.com/p/ABC/",
    );
    expect(postMetadataOf({ category: "reddit", title: "Title", selftext: "Body", permalink: "/r/pics/comments/abc/title/" })).toEqual({
      caption: "Title\n\nBody",
      postedAt: null,
      url: "https://www.reddit.com/r/pics/comments/abc/title/",
    });
  });

  it("never keeps a link to another site, or one that isn't https", () => {
    expect(postMetadataOf({ category: "instagram", post_url: "https://evil.example/p/ABC/", description: "hi" })?.url).toBeNull();
    expect(postMetadataOf({ category: "instagram", post_url: "http://www.instagram.com/p/ABC/", description: "hi" })?.url).toBeNull();
    expect(postMetadataOf({ category: "reddit", title: "t", permalink: "//evil.example/x" })?.url).toBeNull();
    expect(postMetadataOf({ category: "somesite", post_url: "https://somesite.example/1", title: "t" })?.url).toBeNull();
    expect(postMetadataOf({ category: "twitter", tweet_id: "1; drop", content: "x" })?.url).toBeNull();
  });

  it("is null for anything that says nothing", () => {
    expect(postMetadataOf(null)).toBeNull();
    expect(postMetadataFromJson("{not json")).toBeNull();
    expect(postMetadataOf([])).toBeNull();
    expect(postMetadataOf({ category: "twitter", content: "   " })).toBeNull();
  });
});

describe("plainCaption", () => {
  it("keeps at most one blank line and cuts a very long text", () => {
    expect(plainCaption("a\r\n\r\n\r\n\r\nb  \n")).toBe("a\n\nb");
    expect(plainCaption("x".repeat(5000))!.length).toBe(4001);
  });
});

describe("metadataDate", () => {
  it("reads gallery-dl's dates as UTC and Unix seconds", () => {
    expect(metadataDate("2020-01-01 00:00:00")).toBe(Date.UTC(2020, 0, 1));
    expect(metadataDate(1_600_000_000)).toBe(1_600_000_000_000);
    expect(metadataDate("not a date")).toBeNull();
  });
});

describe("readPostMetadata", () => {
  it("drops a link to a site no post comes from", () => {
    expect(readPostMetadata({ caption: "c", postedAt: 5, url: "https://evil.example/" })).toEqual({ caption: "c", postedAt: 5, url: null });
    expect(readPostMetadata({ url: "javascript:alert(1)" })).toBeNull();
  });
});

describe("postLinkLabel", () => {
  it("names the site of a post link", () => {
    expect(postLinkLabel("https://x.com/a/status/1")).toBe("Open on X");
    expect(postLinkLabel("https://www.instagram.com/p/abc/")).toBe("Open on Instagram");
    expect(postLinkLabel("https://example.com/p")).toBe("Open the post");
    expect(postLinkLabel("not a url")).toBe("Open the post");
  });
});
