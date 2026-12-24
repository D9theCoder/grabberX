import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { typedAccount } from "@grabberx/shared/lib/own-files";
import { accountOfLink, linkIn } from "@/lib/account-input";
import { jumpMatches } from "@/lib/quick-jump";

const handle = fc.stringMatching(/^[a-z][a-z0-9_]{3,14}$/).filter((name) => !["home", "search", "explore", "share", "intent", "settings", "messages", "notifications", "about", "login", "signup", "compose", "jobs", "download"].includes(name));

describe("a link pasted or dropped on the app", () => {
  holds("fills in the account it is of, with any words around it", [handle, fc.constantFrom("", "look: ", "see (", "\n"), fc.constantFrom("", " nice", ").", "?s=20&t=abc", "/media")], (name, before, after) => {
    const url = linkIn(`${before}https://x.com/${name}${after}`);
    expect(url && accountOfLink(url)).toEqual({ site: "x", input: name, link: null });
  });

  holds("is nothing in text without one, and typing a link letter by letter changes no site", [fc.string({ maxLength: 60 }), handle], (text, name) => {
    if (!/https?:\/\//i.test(text) && !/(x|twitter|instagram|tiktok|pixiv|reddit|bsky|redd)\./i.test(text)) expect(linkIn(text)).toBeNull();
    let typed = { site: "x" as const, account: "" } as ReturnType<typeof typedAccount>;
    for (const letter of `https://www.instagram.com/${name}`) typed = typedAccount(typed.site, typed.account, typed.account + letter);
    expect(typed.site).toBe("x");
  });

  it("keeps one post as that post, and a page as its address", () => {
    expect(accountOfLink("https://x.com/alice/status/2120165612320411776?s=20")).toMatchObject({ site: "x", input: "alice", link: { post: { id: "2120165612320411776" } } });
    expect(accountOfLink("https://example.com/album/7")).toEqual({ site: "url", input: "https://example.com/album/7", link: null });
    expect(linkIn("vt.tiktok.com/ZS5abcdef/")).toBe("https://vt.tiktok.com/ZS5abcdef/");
    expect(accountOfLink("https://vt.tiktok.com/ZS5abcdef/")).toEqual({ site: "tiktok", input: "https://vt.tiktok.com/ZS5abcdef/", link: null });
    expect(linkIn("x.com/alice")).toBe("https://x.com/alice");
    for (const text of ["src/app/page.tsx", "C:/x/y", "a word", "javascript:alert(1)", "file:///C:/x", "x".repeat(5000)]) expect([text, linkIn(text)]).toEqual([text, null]);
  });
});

holds("Ctrl+K lists only names with what was typed, those that start with it first, and all of them", [fc.array(fc.stringMatching(/^[ab_]{1,6}$/), { maxLength: 30 }), fc.stringMatching(/^[abAB]{1,3}$/)], (names, query) => {
  const found = jumpMatches(names.map((name) => ({ name, detail: "", href: name })), query).map(({ name }) => name);
  const needle = query.toLowerCase();
  expect([...found].sort()).toEqual(names.filter((name) => name.includes(needle)).sort());
  const starts = found.map((name) => name.startsWith(needle));
  expect(starts).toEqual([...starts].sort((a, b) => Number(b) - Number(a)));
});
