import { describe, expect, it } from "vitest";
import { createDefaultSpec } from "./spec";
import type { Advanced, JobSpec } from "./spec";
import { parseJobSpec } from "./spec-schema";
import { postFilterFlagsFor } from "./twitter-id";

const spec = (advanced: Partial<Advanced>, extra: Partial<JobSpec> = {}) => {
  const base = createDefaultSpec({ defaultMedia: "all", cookies: { browser: "none" } });
  return { ...base, account: "acct", ...extra, advanced: { ...base.advanced, ...advanced } };
};

describe("parseJobSpec limits", () => {
  it("refuses a size range upside down, a password in a proxy, and anything but digits in a filter", () => {
    expect(parseJobSpec(spec({ filesizeMin: "2M", filesizeMax: "900k" })).ok).toBe(false);
    expect(parseJobSpec(spec({ filesizeMin: "900k", filesizeMax: "2M" })).ok).toBe(true);

    for (const proxy of ["http://me:a/b@host:8080", "http://me:12/34@host", "http://me:a?b@host", "socks5://me:a#b@host:1"]) {
      expect(parseJobSpec(spec({ proxy })).ok, proxy).toBe(false);
    }
    for (const proxy of ["http://127.0.0.1:8080", "http://me:a%2Fb@host:8080", "socks5h://me:p@ss@host:1080"]) {
      expect(parseJobSpec(spec({ proxy })).ok, proxy).toBe(true);
    }

    expect(() => postFilterFlagsFor("x", "1 or __import__('os')")).toThrow();

    const parsed = parseJobSpec(spec({ sincePostId: "1700000000" }, { site: "bluesky", account: "me.bsky.social" }));
    expect(parsed.ok && parsed.data.advanced.sinceTime).toBe("1700000000");
    expect(parsed.ok && parsed.data.advanced.sincePostId).toBeUndefined();
  });
});
