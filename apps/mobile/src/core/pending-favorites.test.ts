import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import type { Listing } from "./listing";
import { NO_PENDING, parsePendingFavorites, queueFavorites, sendFavorites, withoutEntries, withPendingFavorites } from "./pending-favorites";

const account = (folder: string, favorites?: string[]) => ({ folder, layout: "byType" as const, imageCount: 1, videoCount: 0, totalBytes: 1, favorites });
const listing = (...accounts: ReturnType<typeof account>[]): Listing => ({ version: "1", fetchedAt: 0, accounts, files: [] });

describe("queueFavorites", () => {
  it("doesn't let an earlier press that failed late undo a newer one", () => {
    const pending = queueFavorites(NO_PENDING, "alice", ["1"], false, 20);
    expect(queueFavorites(pending, "alice", ["1"], true, 10)).toBe(pending);
  });
});

describe("withPendingFavorites", () => {
  it("reads back what was written, and gives the same list back when nothing waits", () => {
    const list = listing(account("alice"));
    expect(withPendingFavorites(list, NO_PENDING)).toBe(list);
    expect(withPendingFavorites(null, queueFavorites(NO_PENDING, "alice", ["1"], true, 1))).toBeNull();

    const pending = queueFavorites(NO_PENDING, "alice", ["1"], true, 5);
    expect(parsePendingFavorites(JSON.stringify([...pending, null, { account: "bob" }]))).toEqual(pending);
    expect(parsePendingFavorites(null)).toEqual([]);
    expect(parsePendingFavorites("{}")).toEqual([]);
  });
});

describe("sendFavorites", () => {
  const pending = queueFavorites(queueFavorites(queueFavorites(NO_PENDING, "alice", ["1", "2"], true, 1), "alice", ["3"], false, 2), "bob", ["4"], true, 3);

  it("counts what the PC took before a later batch was refused as saved", async () => {
    const { saved, refused } = await sendFavorites(pending, async (account, keys, _on, onSaved) => {
      if (account !== "alice" || keys.length < 2) return;
      onSaved([keys[0]!]);
      throw new ApiError("refused", "Not valid.", 400);
    });
    expect(saved.map(({ key }) => key).sort()).toEqual(["1", "3", "4"]);
    expect(refused.map(({ key }) => key)).toEqual(["2"]);
  });

  it("keeps what couldn't be sent, and tries again after the PC's own trouble", async () => {
    {
      const save = vi.fn(async (_account: string, _keys: readonly string[], on: boolean) => {
        if (!on) throw new ApiError("unreachable", "Can't reach your PC.");
      });
      const { saved, refused } = await sendFavorites(pending, save);
      expect(save).toHaveBeenCalledTimes(2);
      expect(withoutEntries(pending, [...saved, ...refused]).map(({ key }) => key)).toEqual(["3", "4"]);
    }

    {
      const { saved, refused } = await sendFavorites(pending, async () => {
        throw new ApiError("refused", "Favorites couldn't be saved.", 500);
      });
      expect([...saved, ...refused]).toEqual([]);
    }
  });
});
