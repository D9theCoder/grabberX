import { describe, expect, it } from "vitest";
import { albumHref, PHONE_PAGES } from "@/lib/phone-routes";

describe("albumHref", () => {
  it("links an account under /m/ and escapes its name", () => {
    expect(albumHref("alice")).toBe("/m/alice");
    expect(albumHref("a b#c")).toBe("/m/a%20b%23c");
  });

  it("sends a folder named like a phone page through the Library page, so no account is hidden", () => {
    for (const page of PHONE_PAGES) expect(albumHref(page)).toBe(`/m?account=${page}`);
    // Next matches paths case-sensitively, so only the exact name collides.
    expect(albumHref("History")).toBe("/m/History");
  });
});
