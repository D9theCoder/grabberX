import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OFFLINE_FILES_CACHE,
  OFFLINE_LEGACY_FILES_CACHES,
  OFFLINE_SHELL_CACHE,
} from "@/lib/offline";
import { BACKGROUND_DONE_MESSAGE, BACKGROUND_FETCH_LIMIT, BACKGROUND_FETCH_PREFIX } from "@/lib/offline-background";

// The service worker is a plain script the browser loads, so it cannot import these. The two sides must agree on the
// names or the page and the worker would each keep a cache the other never reads.
const worker = readFileSync(resolve("public", "m", "sw.js"), "utf8");

function constant(name: string): string {
  const match = new RegExp(`const ${name} = (.+?);\s*$`, "m").exec(worker);
  if (!match) throw new Error(`sw.js no longer declares ${name}.`);
  return match[1]!;
}

describe("service worker and page agree on what they share", () => {
  it("uses the shell cache name the page clears", () => {
    expect(JSON.parse(constant("CACHE_NAME"))).toBe(OFFLINE_SHELL_CACHE);
  });

  it("stores copies in the cache the sync engine reads", () => {
    expect(JSON.parse(constant("FILES_CACHE"))).toBe(OFFLINE_FILES_CACHE);
  });

  it("removes the same old copy caches the sync engine removes", () => {
    expect(JSON.parse(constant("LEGACY_FILES_CACHES"))).toEqual([...OFFLINE_LEGACY_FILES_CACHES]);
  });

  it("names background downloads and batches the way the page does", () => {
    expect(JSON.parse(constant("BACKGROUND_PREFIX"))).toBe(BACKGROUND_FETCH_PREFIX);
    expect(Number(constant("BACKGROUND_BATCH"))).toBe(BACKGROUND_FETCH_LIMIT);
    expect(worker).toContain(`"${BACKGROUND_DONE_MESSAGE}"`);
  });

  it("changes the shell cache name together with its contents: a stale name keeps an old page", () => {
    expect(OFFLINE_SHELL_CACHE).toMatch(/^gather-m-shell-v\d+$/);
    expect(OFFLINE_FILES_CACHE).toMatch(/^gather-m-offline-files-v\d+$/);
    expect(OFFLINE_LEGACY_FILES_CACHES).not.toContain(OFFLINE_FILES_CACHE);
  });
});
