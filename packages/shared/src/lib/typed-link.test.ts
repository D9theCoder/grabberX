import { describe, expect, it } from "vitest";
import { linkToOpen, onePostOf, readField, typedInto } from "./typed-link";
import type { SiteId } from "./spec";

const POSTS: [string, SiteId, string, object][] = [
  ["https://x.com/someone/status/1800000000000000001?s=20", "x", "someone", { site: "x", account: "someone", postId: "1800000000000000001" }],
  ["https://www.instagram.com/some.one/p/AbC/", "instagram", "some.one", { site: "url", folder: "some.one" }],
  ["https://www.instagram.com/stories/some.one/3400000000000000000/", "instagram", "some.one", { site: "url", folder: "some.one" }],
  ["https://www.tiktok.com/@some.one/video/7300000000000000001", "tiktok", "some.one", { site: "url", folder: "some.one" }],
  ["https://www.tiktok.com/@some.one/photo/7300000000000000001", "tiktok", "some.one", { site: "url", folder: "some.one" }],
  ["https://bsky.app/profile/name.bsky.social/post/3kxyz", "bluesky", "name.bsky.social", { site: "url", folder: "name.bsky.social" }],
  ["https://www.reddit.com/user/someone/comments/1abc/title/", "reddit", "someone", { site: "url", folder: "someone" }],
];

describe("a link of one post", () => {
  it.each(POSTS)("%s stays one post, pasted on any site's form or over other text", (url, site, input, wanted) => {
    for (const before of ["", "someone.else", `https://example.com/${"a/much/longer/link/".repeat(5)}`]) {
      const field = typedInto("x", before, url);
      expect(field).toMatchObject({ site, input, link: { post: {} } });
      expect(onePostOf(field.link, true)).toMatchObject(wanted);
      expect(onePostOf(field.link, false)).toBeNull();
    }
  });

  it.each(POSTS)("%s means one post when it is typed letter by letter, and nothing is swallowed on the way", (url, site, input) => {
    let field = { site: "x" as SiteId, input: "", link: null as ReturnType<typeof typedInto>["link"] };
    for (const letter of url) field = typedInto(field.site, field.input, field.input + letter);
    expect(field.input).toBe(url);
    expect(readField(field)).toMatchObject({ site, input, link: { post: {} } });
  });

  it("without an account is asked about, and one with it isn't", () => {
    expect(linkToOpen(typedInto("x", "", "https://www.instagram.com/p/AbC/"))).toEqual({ url: "https://www.instagram.com/p/AbC/", share: false });
    expect(linkToOpen(typedInto("x", "", POSTS[1]![0]))).toBeNull();
  });
});

describe("the account field", () => {
  it("takes a share link with the words around it, on any form", () => {
    for (const site of ["x", "tiktok", "url"] as const) {
      const field = typedInto(site, "", "Check this out https://vt.tiktok.com/ZS5abcdef/ wow");
      expect(field).toMatchObject({ site: "tiktok", input: "https://vt.tiktok.com/ZS5abcdef/" });
      expect(linkToOpen(field)).toEqual({ url: "https://vt.tiktok.com/ZS5abcdef/", share: true });
    }
  });

  it("takes an account's link, its stories' link and a plain name as before", () => {
    expect(typedInto("x", "", "https://www.instagram.com/some.one/?igsh=x")).toMatchObject({ site: "instagram", input: "some.one", link: null });
    expect(typedInto("x", "", "https://www.tiktok.com/@some.one/stories")).toMatchObject({ site: "tiktok", input: "some.one", content: ["stories"] });
    expect(typedInto("reddit", "some", "someone")).toEqual({ site: "reddit", input: "someone", link: null });
    expect(typedInto("url", "", "https://www.instagram.com/p/AbC/")).toMatchObject({ site: "url" });
  });
});
