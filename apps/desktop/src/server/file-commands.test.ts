import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ forgotten: [] as string[], hidden: [] as string[], recycled: [] as string[], invalidated: [] as string[] }));

vi.mock("@/server/media", () => {
  class MediaPathError extends Error {
    constructor(
      message: string,
      readonly status: 400 | 404,
    ) {
      super(message);
    }
  }
  return {
    MediaPathError,
    statMediaFile: async (_account: string, path: string) => {
      if (path.startsWith("gone/")) throw new MediaPathError("That file doesn't exist.", 404);
      if (path.startsWith("bad/")) throw new MediaPathError("That path isn't valid.", 400);
      return { full: `/media/${path}` };
    },
  };
});
vi.mock("@/server/account-removal", () => ({ removeIfEmpty: async () => false, restoreRemovedAccount: async () => true }));
vi.mock("@/server/recycle", () => ({
  sendToRecycleBin: async (paths: string[]) => paths.map((path) => calls.recycled.push(path) > 0),
}));
vi.mock("@/server/gallery-state", () => ({ forgetFile: async (_account: string, path: string) => void calls.forgotten.push(path) }));
vi.mock("@/server/drive/catalog", () => ({ removeDriveFiles: async (_account: string, paths: string[]) => void calls.hidden.push(...paths) }));
vi.mock("@/server/drive/removals", () => ({ removeFromDriveSoon: () => {} }));
vi.mock("@/server/drive/settings", () => ({ isDriveEnabled: async () => true }));
vi.mock("@/server/library", () => ({ invalidateAccountStats: (account: string) => void calls.invalidated.push(account) }));

const { recycleAccountFiles } = await import("@/server/file-commands");

beforeEach(() => {
  for (const list of Object.values(calls)) list.length = 0;
});

describe("recycleAccountFiles", () => {
  it("counts a file that is already gone as deleted and forgets it", async () => {
    const deleted = ["gone/2.jpg", "Image/1.jpg"];
    expect(await recycleAccountFiles("alice", ["Image/1.jpg", "gone/2.jpg"])).toEqual({ deleted, failed: [] });
    expect(calls).toEqual({ recycled: ["/media/Image/1.jpg"], forgotten: deleted, hidden: deleted, invalidated: ["alice"] });
  });

  it("still reports an invalid path as failed", async () => {
    expect(await recycleAccountFiles("alice", ["bad/x.jpg"])).toEqual({ deleted: [], failed: ["bad/x.jpg"] });
    expect([calls.forgotten, calls.invalidated]).toEqual([[], []]);
  });
});
