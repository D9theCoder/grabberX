import { describe, expect, it } from "vitest";
import { isSinglesFolder, mayBeSingle, singleTitle, siteNameOf } from "./singles";

const page = "https://www.example.com/watch/some-video";

describe("what may go to Singles", () => {
  it.each([
    "https://x.com/alice/status/1800000000000000001",
    "https://www.instagram.com/p/AbC123/",
    "https://www.tiktok.com/@alice/video/7300000000000000001",
    "https://www.pixiv.net/en/artworks/100000001",
  ])("leaves %s with its account", (account) => {
    expect(mayBeSingle({ site: "url", account })).toBe(false);
  });
});

it("knows its folder in any case, and names a file and its site", () => {
  expect(isSinglesFolder("singles")).toBe(true);
  expect(isSinglesFolder("Singles_2")).toBe(false);

  expect(siteNameOf(page)).toBe("example.com");
  expect(singleTitle("my-first_video.mp4")).toBe("my first video");
  expect(singleTitle("A day - part 2.mp4")).toBe("A day - part 2");
  expect(singleTitle("2026-12-23.mp4")).toBe("2026-12-23");
});
