import { describe, expect, it } from "vitest";
import { linkProblem, openedSpec, openLink, readAsked, shareLinkIn, siteOfShare, unopened, withOpenedLink } from "./open-link";
import type { Asked, LinkTools } from "./open-link";
import { readSharedLink } from "./shared-link";

type Page = { status?: number; location?: string; text?: string };

/** The web as these pages, and gallery-dl as these answers. Anything else can't be reached. */
function tools(pages: Record<string, Page>, asked: Record<string, Asked> = {}) {
  const visited: string[] = [];
  const all: LinkTools = {
    web: async (url) => {
      visited.push(url);
      const page = pages[url];
      if (!page) throw new Error("no answer");
      return { status: page.status ?? (page.location ? 301 : 200), location: page.location ?? null, text: page.text ?? "" };
    },
    galleryDl: async (url) => asked[url] ?? null,
  };
  return { all, visited };
}

const TT = "https://vt.tiktok.com/ZS5abcdef/";
const IG = "https://www.instagram.com/share/Rt37JFpj-";
const card = (site: string, url: string) => `${site}?url=${encodeURIComponent(url)}`;

describe("a share link", () => {
  it.each([
    ["https://vt.tiktok.com/ZS5abcdef/", TT, "tiktok"],
    ["Look at this! https://vt.tiktok.com/ZS5abcdef/ #fyp", TT, "tiktok"],
    ["vm.tiktok.com/ZM5abcdef", "https://vm.tiktok.com/ZM5abcdef", "tiktok"],
    ["https://www.tiktok.com/t/ZT8abcdef/?k=1", "https://www.tiktok.com/t/ZT8abcdef/", "tiktok"],
    ["https://www.instagram.com/share/Rt37JFpj-", IG, "instagram"],
    ["https://www.instagram.com/share/reel/BAabc_12/?igsh=x", "https://www.instagram.com/share/reel/BAabc_12/", "instagram"],
    ["https://www.reddit.com/r/pics/s/AbCdEf1234", "https://www.reddit.com/r/pics/s/AbCdEf1234", "reddit"],
    ["https://pixiv.me/someone", "https://pixiv.me/someone", "pixiv"],
    ["https://www.facebook.com/share/p/1Abc/?mibextid=x", "https://www.facebook.com/share/p/1Abc/", "url"],
  ])("is found in %s", (text, link, site) => {
    expect(shareLinkIn(text)).toBe(link);
    expect(unopened(text)).toEqual({ url: link, share: true });
    expect(siteOfShare(link)).toBe(site);
  });

  it.each(["https://www.tiktok.com/@some.one", "https://x.com/someone/status/1800000000000000001", "someone", "a/b", "https://eviltiktok.com/t/ZT8abcdef/", "https://vt.tiktok.com.evil.example/ZS5abcdef/", "https://www.instagram.com/share.me/"])(
    "is none in %s",
    (text) => expect(shareLinkIn(text)).toBeNull(),
  );

  it("becomes the account, the post or the story it leads to", async () => {
    const at = async (location: string) => openLink(TT, tools({ [TT]: { location } }).all);
    expect(await at("https://www.tiktok.com/@some.one?_t=1&_r=1")).toMatchObject({ ok: true, link: { account: { site: "tiktok", input: "some.one" }, post: null } });
    expect(await at("https://www.tiktok.com/@some.one/video/7300000000000000001?_r=1")).toMatchObject({
      ok: true,
      link: { account: { input: "some.one" }, post: { url: "https://www.tiktok.com/@some.one/video/7300000000000000001" } },
    });
    const story = tools({ [IG]: { location: "/stories/some.one/3400000000000000000/?igsh=x" } }).all;
    expect(await openLink(IG, story)).toMatchObject({ ok: true, link: { account: { site: "instagram", input: "some.one" }, post: { url: "https://www.instagram.com/stories/some.one/3400000000000000000/" } } });
    const reddit = "https://www.reddit.com/r/pics/s/AbCdEf1234";
    const post = "https://www.reddit.com/r/pics/comments/1abcde/a_title/";
    const { all } = tools({ [reddit]: { location: `${post}?share_id=x` }, [card("https://www.reddit.com/oembed", post)]: { text: JSON.stringify({ author_name: "someone" }) } });
    expect(await openLink(reddit, all)).toMatchObject({ ok: true, link: { account: { site: "reddit", input: "someone" }, post: { url: post } } });
    const facebook = "https://www.facebook.com/share/p/1Abc/";
    expect(await openLink(facebook, tools({ [facebook]: { location: "https://www.facebook.com/someone/posts/123" } }).all)).toMatchObject({ ok: true, link: { url: "https://www.facebook.com/someone/posts/123", account: null } });
  });

  it("is followed over several steps, past a sign-in page, and never to another site", async () => {
    const next = "https://m.tiktok.com/v/7300000000000000001.html";
    const { all, visited } = tools({ [TT]: { location: next }, [next]: { location: "https://www.tiktok.com/@some.one/video/7300000000000000001" } });
    expect(await openLink(TT, all)).toMatchObject({ ok: true, link: { account: { input: "some.one" } } });
    expect(visited).toEqual([TT, next]);

    const login = tools({ [IG]: { location: "https://www.instagram.com/accounts/login/?next=%2Fsome.one%2F" } }).all;
    expect(await openLink(IG, login)).toMatchObject({ ok: true, link: { account: { input: "some.one" }, post: null } });

    for (const location of ["https://evil.example/@some.one", "http://127.0.0.1/", "javascript:alert(1)", "https://www.tiktok.com:8443/@some.one"]) {
      const away = tools({ [TT]: { location }, [location]: { location: "https://www.tiktok.com/@other" } });
      expect(await openLink(TT, away.all)).toEqual({ ok: false, reason: "unreachable" });
      expect(away.visited).toEqual([TT]);
    }
  });

  it("says whether nothing is behind it or nobody answered, and asks gallery-dl before it gives up", async () => {
    expect(await openLink(TT, tools({ [TT]: { location: "https://www.tiktok.com/?_r=1" } }).all)).toEqual({ ok: false, reason: "gone" });
    expect(await openLink(IG, tools({ [IG]: { status: 404 } }).all)).toEqual({ ok: false, reason: "gone" });
    expect(await openLink(IG, tools({}).all)).toEqual({ ok: false, reason: "unreachable" });
    expect(linkProblem(IG, "unreachable")).toContain("Instagram didn't open");
    const signedIn = tools({ [IG]: {} }, { [IG]: { leads: "https://www.instagram.com/reel/AbC/" }, "https://www.instagram.com/reel/AbC/": { owner: "some.one" } });
    expect(await openLink(IG, signedIn.all)).toMatchObject({ ok: true, link: { account: { input: "some.one" }, post: { url: "https://www.instagram.com/some.one/reel/AbC/" } } });
  });
});

describe("whose post a link is of", () => {
  it.each([
    ["https://x.com/i/status/1800000000000000001", "https://publish.x.com/oembed", { author_url: "https://x.com/someone" }, "https://x.com/someone/status/1800000000000000001"],
    ["https://www.tiktok.com/@/video/7300000000000000001", "https://www.tiktok.com/oembed", { author_url: "https://www.tiktok.com/@someone" }, "https://www.tiktok.com/@someone/video/7300000000000000001"],
  ])("is asked of the site for %s", async (url, site, answer, named) => {
    const opened = await openLink(url, tools({ [card(site, url)]: { text: JSON.stringify(answer) } }).all);
    expect(opened).toMatchObject({ ok: true, link: { account: { input: "someone" }, post: { url: named } } });
  });

  it("is read from Instagram's page, or asked of gallery-dl, and stays unknown when neither says", async () => {
    const url = "https://www.instagram.com/p/AbC123/";
    for (const text of ['<meta property="og:url" content="https://www.instagram.com/some.one/p/AbC123/" />', '<meta name="twitter:title" content="Some One (&#064;some.one) • Instagram photo" />']) {
      expect(await openLink(url, tools({ [url]: { text } }).all)).toMatchObject({ link: { account: { input: "some.one" } } });
    }
    expect(await openLink(url, tools({}, { [url]: { owner: "some.one" } }).all)).toMatchObject({ link: { account: { input: "some.one" } } });
    expect(await openLink(url, tools({}).all)).toEqual({ ok: true, link: readSharedLink(url) });
    const art = "https://www.pixiv.net/artworks/90000001";
    expect(await openLink(art, tools({}, { [art]: { owner: "12345" } }).all)).toMatchObject({ link: { account: { site: "pixiv", input: "12345" }, post: { url: art } } });
  });

  it("is read from what gallery-dl prints", () => {
    expect(readAsked('[[2, {"category": "instagram", "username": "some.one", "user": {"id": "1"}}], [3, "https://x", {}]]')).toEqual({ owner: "some.one" });
    expect(readAsked('[[2, {"category": "twitter", "author": {"name": "someone"}, "user": {"name": "other"}}]]')).toEqual({ owner: "someone" });
    expect(readAsked('[[2, {"category": "pixiv", "user": {"id": 12345, "account": "x"}}]]')).toEqual({ owner: "12345" });
    expect(readAsked('[[2, {"category": "tiktok", "author": {"uniqueId": "someone"}, "user": "someone"}]]')).toEqual({ owner: "someone" });
    expect(readAsked('[[6, "https://www.instagram.com/p/AbC/", {}]]')).toEqual({ leads: "https://www.instagram.com/p/AbC/" });
    for (const text of ["", "nonsense", "{}", "[]", "[[2, null]]", "[[2, {}]]"]) expect(readAsked(text)).toBeNull();
  });
});

describe("a download of such a link", () => {
  const story = readSharedLink("https://www.tiktok.com/@some.one/video/7300000000000000001")!;

  it("goes to the account's folder, unless the person named one", async () => {
    const open = async () => ({ ok: true, link: story }) as const;
    const asked = { site: "url" as const, account: TT, folder: "tiktok_posts" };
    expect(await withOpenedLink(asked, open)).toEqual({
      ok: true,
      spec: { site: "url", account: story.post!.url, folder: "some.one" },
      whose: { site: "tiktok", account: "some.one" },
    });
    expect(await withOpenedLink({ ...asked, folder: "mine" }, open)).toEqual({ ok: true, spec: { site: "url", account: story.post!.url, folder: "mine" } });
    expect(await withOpenedLink({ site: "x" as const, account: "someone" }, () => Promise.reject(new Error("not asked")))).toMatchObject({ ok: true });
  });

  it("of a profile is of the account, and one of nothing says so", async () => {
    const profile = readSharedLink("https://www.tiktok.com/@some.one")!;
    expect(openedSpec({ site: "url", account: TT, folder: "tiktok_posts" }, profile)).toEqual({ site: "tiktok", account: "some.one" });
    expect(await withOpenedLink({ site: "tiktok" as const, account: TT }, async () => ({ ok: false, reason: "gone" }))).toMatchObject({ ok: false });
    // Whose post it is can stay unknown: it is downloaded all the same.
    expect(await withOpenedLink({ site: "url" as const, account: "https://www.instagram.com/p/AbC/" }, async () => ({ ok: false, reason: "unreachable" }))).toMatchObject({ ok: true });
  });
});
