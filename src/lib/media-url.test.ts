import { describe, expect, it } from "vitest";
import { formEncode, mediaUrl } from "@/lib/media-url";

const viaSearchParams = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

describe("formEncode", () => {
  it("writes every character as URLSearchParams does", () => {
    for (let code = 0; code <= 0xffff; code += 1) {
      const value = `a${String.fromCharCode(code)}b`;
      if (formEncode(value) !== viaSearchParams(value)) expect([code, formEncode(value)]).toEqual([code, viaSearchParams(value)]);
    }
  });

  it.each(["Image/it's (1) ~ cool! *.jpg", "Image/100%20 done+.jpg", "作品 🎨.png", ""])("matches for %j", (value) => {
    expect(formEncode(value)).toBe(viaSearchParams(value));
  });
});

describe("mediaUrl", () => {
  it("keeps the order account, path, thumb, v", () => {
    const expected = new URLSearchParams({ account: "a b", path: "Image/1 (2).jpg", thumb: "480", v: "a-1f" });
    expect(mediaUrl("a b", "Image", "1 (2).jpg", 480, "a-1f")).toBe(`/api/media?${expected.toString()}`);
  });

  it("leaves out what it isn't given", () => {
    expect(mediaUrl("a", "", "Video/1.mp4")).toBe("/api/media?account=a&path=Video%2F1.mp4");
  });
});
