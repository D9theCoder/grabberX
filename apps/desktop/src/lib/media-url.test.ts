import { describe, expect, it } from "vitest";
import { mediaUrl } from "@/lib/media-url";

describe("mediaUrl", () => {
  it("leaves out what it isn't given", () => {
    expect(mediaUrl("a", "", "Video/1.mp4")).toBe("/api/media?account=a&path=Video%2F1.mp4");
  });
});
