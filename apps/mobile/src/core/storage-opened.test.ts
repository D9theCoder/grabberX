import { describe, expect, it, vi } from "vitest";
import type { OfflineIndexAccount, OfflineIndexFile } from "@grabberx/shared/lib/offline";
import * as favorites from "./favorites";
import { DEFAULT_KEEP } from "./keep";
import type { Listing } from "./listing";
import { openedHereBytes } from "./storage";

vi.mock("./favorites", async (original) => {
  const real = await original<typeof import("./favorites")>();
  return { ...real, favoritesOf: vi.fn(real.favoritesOf) };
});

const idOf = (minute: number) => ((BigInt(Date.UTC(2025, 0, 1)) + BigInt(minute) * 60_000n - 1288834974657n) << 22n).toString();

function file(minute: number): OfflineIndexFile {
  const filename = `${idOf(minute)}_1.jpg`;
  return { id: `ann/${filename}`, account: "ann", folder: "", filename, kind: "image", size: 10, mtime: 0, v: "1" };
}

function listing(count: number, starred: number[]): Listing {
  const account: OfflineIndexAccount = { site: "x", folder: "ann", layout: "flat", imageCount: count, videoCount: 0, totalBytes: 0, favorites: starred.map(idOf) };
  return { version: "1", fetchedAt: 0, accounts: [account], files: Array.from({ length: count }, (_, at) => file(at)) };
}

describe("what opened files take here", () => {
  it("counts only files kept because they were opened, not those a favorite keeps", () => {
    const list = listing(3, [1]);
    const [a, b, c] = list.files as [OfflineIndexFile, OfflineIndexFile, OfflineIndexFile];
    const keep = { ...DEFAULT_KEEP, favorites: true, autoOpened: "both" as const, opened: { [a.id]: 1, [b.id]: 2 } };
    expect(openedHereBytes(list, keep, (kept) => (kept.id === c.id ? 99 : 10))).toBe(10);
  });

  // Asked once for every file, a library of a few thousand froze the phone when Storage → Kept files was tapped.
  it("works out the favorites once however large the library is", () => {
    const spy = vi.mocked(favorites.favoritesOf);
    spy.mockClear();
    const list = listing(5000, [0, 10, 20]);
    const keep = { ...DEFAULT_KEEP, favorites: true, autoOpened: "both" as const, opened: { [list.files[5]!.id]: 1 } };
    expect(openedHereBytes(list, keep, () => 10)).toBe(10);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("doesn't read the favorites when they aren't kept", () => {
    const spy = vi.mocked(favorites.favoritesOf);
    spy.mockClear();
    const list = listing(3, [1]);
    expect(openedHereBytes(list, { ...DEFAULT_KEEP, autoOpened: "both", opened: { [list.files[1]!.id]: 1 } }, () => 7)).toBe(7);
    expect(spy).not.toHaveBeenCalled();
  });
});
