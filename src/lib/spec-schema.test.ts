import { describe, expect, it } from "vitest";
import { createDefaultSpec } from "@/lib/spec";
import type { Advanced, JobSpec } from "@/lib/spec";
import { parseJobSpec } from "@/lib/spec-schema";
import { postFilterFlagsFor } from "@/lib/twitter-id";

const spec = (advanced: Partial<Advanced>, extra: Partial<JobSpec> = {}) => {
  const base = createDefaultSpec({ defaultMedia: "all", cookies: { browser: "none" } });
  return { ...base, account: "acct", ...extra, advanced: { ...base.advanced, ...advanced } };
};

describe("parseJobSpec limits", () => {
  it("refuses a size range that is upside down, comparing units", () => {
    expect(parseJobSpec(spec({ filesizeMin: "2M", filesizeMax: "900k" })).ok).toBe(false);
    expect(parseJobSpec(spec({ filesizeMin: "900k", filesizeMax: "2M" })).ok).toBe(true);
  });

  it("refuses a proxy whose password would be read as a path and shown in History", () => {
    for (const proxy of ["http://me:a/b@host:8080", "http://me:12/34@host", "http://me:a?b@host", "socks5://me:a#b@host:1"]) {
      expect(parseJobSpec(spec({ proxy })).ok, proxy).toBe(false);
    }
    for (const proxy of ["http://127.0.0.1:8080", "http://me:a%2Fb@host:8080", "socks5h://me:p@ss@host:1080"]) {
      expect(parseJobSpec(spec({ proxy })).ok, proxy).toBe(true);
    }
  });

  it("moves a date site's old cutoff to its own setting", () => {
    const parsed = parseJobSpec(spec({ sincePostId: "1700000000" }, { site: "bluesky", account: "me.bsky.social" }));
    expect(parsed.ok && parsed.data.advanced.sinceTime).toBe("1700000000");
    expect(parsed.ok && parsed.data.advanced.sincePostId).toBeUndefined();
  });

  it("never lets anything but digits into gallery-dl's filter expression", () => {
    expect(() => postFilterFlagsFor("x", "1 or __import__('os')")).toThrow();
  });
});
