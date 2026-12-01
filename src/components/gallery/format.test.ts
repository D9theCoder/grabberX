import { describe, expect, it } from "vitest";
import { formatDuration, postDateOf, postIdOf, postInfoOf, postUrlOf, sortFiles } from "./format";

describe("post helpers", () => {
  it("reads the post id from a filename", () => {
    expect(postIdOf("1800000000000000000_2.jpg")).toBe("1800000000000000000");
    expect(postIdOf("notes.jpg")).toBeNull();
    expect(postIdOf("12_1.jpg")).toBeNull();
  });

  it("derives the post date from the id", () => {
    expect(postDateOf("1800000000000000000")?.getUTCFullYear()).toBe(2024);
    expect(postDateOf("abc")).toBeNull();
  });

  it("builds the post link", () => {
    expect(postUrlOf("1800000000000000000")).toBe("https://x.com/i/status/1800000000000000000");
  });

  it("resolves site-specific post info without mislabeling non-X files as X tweets", () => {
    expect(postInfoOf("1800000000000000000_1.jpg", "x")).toMatchObject({
      id: "1800000000000000000",
      url: "https://x.com/i/status/1800000000000000000",
      label: "Open on X",
    });
    expect(postInfoOf("12345678_p0.png", "pixiv")).toEqual({
      id: "12345678",
      date: null,
      url: "https://www.pixiv.net/artworks/12345678",
      label: "Open on Pixiv",
    });
    expect(postInfoOf("3512345678901234567_1.jpg", "instagram")).toBeNull();
    // Without a known site, short numeric IDs (e.g. Pixiv/Fapello) are not decoded as X snowflakes.
    expect(postInfoOf("12345678_1.jpg")).toBeNull();
  });

  it("dates Instagram files from the post id and gives a carousel one id", () => {
    const single = postInfoOf("2914822265913150732.jpg", "instagram");
    expect(single).toEqual({ id: "2914822265913150732", date: expect.any(Date) });
    expect(single!.date!.toISOString().slice(0, 7)).toBe("2022-08");
    expect(postInfoOf("2914822265913150732_2914822261735468044.jpg", "instagram")).toEqual(single);
    expect(postInfoOf("2914822265913150732_2914822261735477538.mp4", "instagram")?.id).toBe(single!.id);
    // History can be pruned; the carousel name is still only Instagram's, and never an X date.
    expect(postInfoOf("2241380313565249813_2241380311325585395.jpg")?.date?.getUTCFullYear()).toBe(2020);
  });

  it("dates TikTok files from the video id, with or without a photo number", () => {
    const video = postInfoOf("7284378509680594218 #cosplay #fyp .mp4", "url");
    expect(video).toEqual({ id: "7284378509680594218", date: expect.any(Date) });
    expect(video!.date!.toISOString().slice(0, 7)).toBe("2023-09");
    expect(postInfoOf("7284378509680594218_02 a title.jpg", "url")?.id).toBe(video!.id);
    expect(postInfoOf("7284378509680594218 #cosplay .mp4")?.id).toBe(video!.id);
  });

  it("leaves other link downloads undated", () => {
    expect(postInfoOf("takomayuyi_304.mp4", "url")).toBeNull();
    expect(postInfoOf("673849331144470528-e5j0J9da.mp4", "url")).toBeNull();
    expect(postInfoOf("1234567890123456789 notes.jpg", "url")).toBeNull();
  });
});

describe("formatDuration", () => {
  it("formats minutes and seconds", () => {
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(125.4)).toBe("2:05");
    expect(formatDuration(Number.NaN)).toBe("");
  });
});

describe("sortFiles", () => {
  const files = [
    { name: "1800000000000000010_1.jpg", mtimeMs: 2 },
    { name: "1800000000000000002_1.jpg", mtimeMs: 3 },
    { name: "1800000000000000002_2.jpg", mtimeMs: 1 },
  ];

  it("orders newest first by post id, then by number", () => {
    expect(sortFiles(files, "newest").map((file) => file.name)).toEqual([
      "1800000000000000010_1.jpg",
      "1800000000000000002_2.jpg",
      "1800000000000000002_1.jpg",
    ]);
  });

  it("orders oldest first and by name", () => {
    expect(sortFiles(files, "oldest")[0]!.name).toBe("1800000000000000002_1.jpg");
    expect(sortFiles(files, "name").map((file) => file.name)).toEqual([
      "1800000000000000002_1.jpg",
      "1800000000000000002_2.jpg",
      "1800000000000000010_1.jpg",
    ]);
  });
});
