import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { HANDLES, jobSpec } from "@grabberx/shared/testing/arbitraries";
import { accountIdentity } from "./own-files";
import { isPostLinkRun } from "./shared-link";
import { siteOfSpec } from "./site-split";
import { folderNameFor } from "./sites";
import type { JobSpec } from "./spec";
import { modernSource, modernSpec, newTikTokSpec, oldTikTokFolder, oldTikTokFolders, tiktokProfileOf } from "./tiktok";

const handle = fc.stringMatching(HANDLES.tiktok);
/** How a profile's address was pasted before TikTok was a site. */
const pasted = fc
  .tuple(handle, fc.constantFrom("https://www.tiktok.com", "https://tiktok.com", "https://m.tiktok.com", "http://www.tiktok.com"), fc.constantFrom("", "/", "?lang=en", "/?_t=1&_r=1", "/posts"))
  .map(([name, host, end]) => ({ name, url: `${host}/@${name}${end}` }));
const old = fc.tuple(jobSpec, pasted).map(([spec, { name, url }]): { name: string; spec: JobSpec } => {
  const { content: _content, ...rest } = spec;
  return { name, spec: { ...rest, site: "url", account: url } };
});

describe("TikTok accounts from when they were pasted links", () => {
  holds("a download on record becomes one of the account, in the very folder it was in", [old], ({ name, spec }) => {
    const now = modernSpec(spec);
    return (now.site as string) === "tiktok" && now.account === name && folderNameFor(now) === folderNameFor(spec) && siteOfSpec(spec) === "tiktok";
  }, { runs: 300 });

  holds("doing it twice changes nothing, and every other download stays as it is", [fc.oneof(jobSpec, old.map(({ spec }) => spec))], (spec) => {
    const now = modernSpec(spec);
    return JSON.stringify(modernSpec(now)) === JSON.stringify(now) && (now === spec) === (tiktokProfileOf(spec) === null);
  });

  holds("a new download of the link gets the plain username, unless a folder was chosen", [pasted, fc.option(fc.constantFrom("mine", "clips"), { nil: undefined })], ({ name, url }, folder) => {
    const now = newTikTokSpec({ site: "url", account: url, ...(folder ? { folder } : {}) });
    return (now.site as string) === "tiktok" && now.account === name && folderNameFor(now) === (folder ?? folderNameFor({ site: "tiktok", account: name }));
  });

  holds("a phone that still names the folder after the link gets the plain username too", [handle], (name) => {
    const url = `https://www.tiktok.com/@${name}`;
    return newTikTokSpec({ site: "url", account: url, folder: oldTikTokFolder(name) }).folder === undefined;
  });

  holds("the link and the username are one account in the library", [pasted], ({ name, url }) =>
    accountIdentity({ site: "url", account: url }) === accountIdentity({ site: "tiktok", account: name.toUpperCase() }) &&
    modernSource({ site: "url", account: url }).account === name);

  it("leaves a video, a short link and someone's likes alone", () => {
    for (const account of ["https://www.tiktok.com/@a/video/7300000000000000000", "https://vm.tiktok.com/ZSabc/", "https://www.tiktok.com/@a/liked"]) {
      const spec = { site: "url" as const, account };
      expect(modernSpec(spec)).toBe(spec);
      expect(newTikTokSpec(spec)).toBe(spec);
    }
    expect(isPostLinkRun({ site: "url", account: "https://www.tiktok.com/@a/video/7300000000000000000" })).toBe(true);
    expect(oldTikTokFolder("alice")).toBe("tiktok.com__alice");
    expect(oldTikTokFolders("alice")).toEqual(["tiktok.com__alice", "m.tiktok.com__alice"]);
  });
});
