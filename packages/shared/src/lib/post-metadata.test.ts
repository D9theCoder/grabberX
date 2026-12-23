import { describe, expect, it } from "vitest";
import { metadataDate, plainCaption, postMetadataFromJson, postMetadataOf, postLinkLabel, readPostMetadata } from "./post-metadata";

describe("postMetadataOf", () => {
  it("reads the text, UTC date and link of X, Instagram, Reddit and Pixiv", () => {
    // Written as gallery-dl writes it: the id is a bare number too big for a JavaScript number.
    const json = '{"category": "twitter", "tweet_id": 1800000000000000001, "author": {"id": 99, "name": "someone"}, "content": "Hello &amp; welcome", "date": "2024-06-10 08:30:00"}';
    expect(postMetadataFromJson(json)).toEqual({
      caption: "Hello & welcome",
      postedAt: Date.UTC(2024, 5, 10, 8, 30, 0),
      url: "https://x.com/someone/status/1800000000000000001",
    });

    const data = { category: "pixiv", id: 123456, title: "Sky", caption: "Line one<br />Line <a href=\"x\">two</a>", date: "2023-01-02T03:04:05+09:00" };
    expect(postMetadataOf(data)).toEqual({
      caption: "Sky\n\nLine one\nLine two",
      postedAt: Date.parse("2023-01-02T03:04:05+09:00"),
      url: "https://www.pixiv.net/artworks/123456",
    });

    expect(postMetadataOf({ category: "instagram", post_url: "https://www.instagram.com/p/ABC/", description: "hi" })?.url).toBe(
      "https://www.instagram.com/p/ABC/",
    );
    expect(postMetadataOf({ category: "reddit", title: "Title", selftext: "Body", permalink: "/r/pics/comments/abc/title/" })).toEqual({
      caption: "Title\n\nBody",
      postedAt: null,
      url: "https://www.reddit.com/r/pics/comments/abc/title/",
    });

    expect(metadataDate("2020-01-01 00:00:00")).toBe(Date.UTC(2020, 0, 1));
    expect(metadataDate(1_600_000_000)).toBe(1_600_000_000_000);
    expect(metadataDate("not a date")).toBeNull();
  });

  it("keeps only https links to a post's own site, and names it", () => {
    expect(postMetadataOf({ category: "instagram", post_url: "https://evil.example/p/ABC/", description: "hi" })?.url).toBeNull();
    expect(postMetadataOf({ category: "instagram", post_url: "http://www.instagram.com/p/ABC/", description: "hi" })?.url).toBeNull();
    expect(postMetadataOf({ category: "reddit", title: "t", permalink: "//evil.example/x" })?.url).toBeNull();
    expect(postMetadataOf({ category: "somesite", post_url: "https://somesite.example/1", title: "t" })?.url).toBeNull();
    expect(postMetadataOf({ category: "twitter", tweet_id: "1; drop", content: "x" })?.url).toBeNull();

    expect(readPostMetadata({ caption: "c", postedAt: 5, url: "https://evil.example/" })).toEqual({ caption: "c", postedAt: 5, url: null });
    expect(readPostMetadata({ url: "javascript:alert(1)" })).toBeNull();

    expect(postLinkLabel("https://x.com/a/status/1")).toBe("Open on X");
    expect(postLinkLabel("https://www.instagram.com/p/abc/")).toBe("Open on Instagram");
    expect(postLinkLabel("https://example.com/p")).toBe("Open the post");
    expect(postLinkLabel("not a url")).toBe("Open the post");
  });

  it("is null for anything that says nothing, and cuts a very long text", () => {
    expect(postMetadataOf(null)).toBeNull();
    expect(postMetadataFromJson("{not json")).toBeNull();
    expect(postMetadataOf([])).toBeNull();
    expect(postMetadataOf({ category: "twitter", content: "   " })).toBeNull();

    expect(plainCaption("a\r\n\r\n\r\n\r\nb  \n")).toBe("a\n\nb");
    expect(plainCaption("x".repeat(5000))!.length).toBe(4001);
  });
});
