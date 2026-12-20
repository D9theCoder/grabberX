import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import type { Listing } from "./listing";
import { dropFavorites, NO_PENDING, parsePendingFavorites, queueFavorites, sendFavorites, withoutEntries, withPendingFavorites } from "./pending-favorites";

const account = (folder: string, favorites?: string[]) => ({ folder, layout: "byType" as const, imageCount: 1, videoCount: 0, totalBytes: 1, favorites });
const listing = (...accounts: ReturnType<typeof account>[]): Listing => ({ version: "1", fetchedAt: 0, accounts, files: [] });
const favoritesIn = (list: Listing | null, folder: string) => list?.accounts.find((entry) => entry.folder === folder)?.favorites;

describe("queueFavorites", () => {
  it("keeps one entry per post, the last press counting", () => {
    let pending = queueFavorites(NO_PENDING, "alice", ["1", "2", "2"], true, 10);
    pending = queueFavorites(pending, "alice", ["1"], false, 20);
    expect(pending).toEqual([
      { account: "alice", key: "2", on: true, at: 10 },
      { account: "alice", key: "1", on: false, at: 20 },
    ]);
  });

  it("keeps the same post key of two accounts apart", () => {
    const pending = queueFavorites(queueFavorites(NO_PENDING, "alice", ["1"], true, 1), "bob", ["1"], false, 2);
    expect(pending).toHaveLength(2);
    expect(dropFavorites(pending, "alice", ["1"])).toEqual([{ account: "bob", key: "1", on: false, at: 2 }]);
  });

  it("doesn't let an earlier press that failed late undo a newer one", () => {
    const pending = queueFavorites(NO_PENDING, "alice", ["1"], false, 20);
    expect(queueFavorites(pending, "alice", ["1"], true, 10)).toBe(pending);
  });
});

describe("withPendingFavorites", () => {
  it("lays the changes over whatever list the PC sends", () => {
    const pending = queueFavorites(queueFavorites(NO_PENDING, "alice", ["new"], true, 1), "alice", ["old"], false, 2);
    for (const list of [listing(account("alice", ["old"])), listing(account("alice", ["old", "other"]))]) {
      expect(favoritesIn(withPendingFavorites(list, pending), "alice")).toContain("new");
      expect(favoritesIn(withPendingFavorites(list, pending), "alice")).not.toContain("old");
      expect(favoritesIn(list, "alice")).toContain("old");
    }
  });

  it("gives the same list back when nothing waits, and copes with none", () => {
    const list = listing(account("alice"));
    expect(withPendingFavorites(list, NO_PENDING)).toBe(list);
    expect(withPendingFavorites(null, queueFavorites(NO_PENDING, "alice", ["1"], true, 1))).toBeNull();
  });
});

describe("sendFavorites", () => {
  const pending = queueFavorites(queueFavorites(queueFavorites(NO_PENDING, "alice", ["1", "2"], true, 1), "alice", ["3"], false, 2), "bob", ["4"], true, 3);

  it("sends one request per account and direction", async () => {
    const save = vi.fn(async (_account: string, _keys: readonly string[], _on: boolean) => {});
    const { saved, refused } = await sendFavorites(pending, save);
    expect(save.mock.calls.map(([account, keys, on]) => [account, keys, on])).toEqual([
      ["alice", ["1", "2"], true],
      ["alice", ["3"], false],
      ["bob", ["4"], true],
    ]);
    expect(withoutEntries(pending, [...saved, ...refused])).toEqual([]);
  });

  it("counts what the PC took before a later batch was refused as saved", async () => {
    const { saved, refused } = await sendFavorites(pending, async (account, keys, _on, onSaved) => {
      if (account !== "alice" || keys.length < 2) return;
      onSaved([keys[0]!]);
      throw new ApiError("refused", "Not valid.", 400);
    });
    expect(saved.map(({ key }) => key).sort()).toEqual(["1", "3", "4"]);
    expect(refused.map(({ key }) => key)).toEqual(["2"]);
  });

  it("gives up on what the PC refuses", async () => {
    const { saved, refused } = await sendFavorites(pending, async () => {
      throw new ApiError("refused", "Favorites are read-only on this phone.", 403);
    });
    expect(saved).toEqual([]);
    expect(refused).toHaveLength(4);
  });

  it("keeps what couldn't be sent, and stops asking a PC that is gone", async () => {
    const save = vi.fn(async (_account: string, _keys: readonly string[], on: boolean) => {
      if (!on) throw new ApiError("unreachable", "Can't reach your PC.");
    });
    const { saved, refused } = await sendFavorites(pending, save);
    expect(save).toHaveBeenCalledTimes(2);
    expect(withoutEntries(pending, [...saved, ...refused]).map(({ key }) => key)).toEqual(["3", "4"]);
  });

  it("tries again after the PC's own trouble", async () => {
    const { saved, refused } = await sendFavorites(pending, async () => {
      throw new ApiError("refused", "Favorites couldn't be saved.", 500);
    });
    expect([...saved, ...refused]).toEqual([]);
  });

  it("keeps a post changed again while the older change was on its way", async () => {
    const { saved } = await sendFavorites(pending, async () => {});
    const now = queueFavorites(pending, "bob", ["4"], false, 9);
    expect(withoutEntries(now, saved)).toEqual([{ account: "bob", key: "4", on: false, at: 9 }]);
  });
});

describe("parsePendingFavorites", () => {
  it("reads back what was written, without what isn't a change", () => {
    const pending = queueFavorites(NO_PENDING, "alice", ["1"], true, 5);
    expect(parsePendingFavorites(JSON.stringify([...pending, null, { account: "bob" }]))).toEqual(pending);
    expect(parsePendingFavorites(null)).toEqual([]);
    expect(parsePendingFavorites("{}")).toEqual([]);
  });
});
