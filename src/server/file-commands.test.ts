import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  forgotten: [] as string[],
  hidden: [] as string[],
  recycled: [] as string[],
  invalidated: [] as string[],
}));

vi.mock("@/server/media", async () => {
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
vi.mock("@/server/recycle", () => ({
  sendToRecycleBin: async (paths: string[]) => {
    calls.recycled.push(...paths);
    return paths.map(() => true);
  },
}));
vi.mock("@/server/gallery-state", () => ({
  forgetFile: async (_account: string, path: string) => {
    calls.forgotten.push(path);
  },
}));
vi.mock("@/server/drive/catalog", () => ({
  hideDriveFile: async (_account: string, path: string) => {
    calls.hidden.push(path);
  },
}));
vi.mock("@/server/drive/settings", () => ({ isDriveEnabled: async () => true }));
vi.mock("@/server/library", () => ({
  invalidateAccountStats: (account: string) => {
    calls.invalidated.push(account);
  },
}));

const { recycleAccountFiles } = await import("@/server/file-commands");

beforeEach(() => {
  calls.forgotten.length = 0;
  calls.hidden.length = 0;
  calls.recycled.length = 0;
  calls.invalidated.length = 0;
});

describe("recycleAccountFiles", () => {
  it("counts a file that is already gone as deleted and forgets it", async () => {
    const result = await recycleAccountFiles("alice", ["Image/1.jpg", "gone/2.jpg"]);

    expect(result).toEqual({ deleted: ["gone/2.jpg", "Image/1.jpg"], failed: [] });
    expect(calls.recycled).toEqual(["/media/Image/1.jpg"]);
    expect(calls.forgotten).toEqual(["gone/2.jpg", "Image/1.jpg"]);
    expect(calls.hidden).toEqual(["gone/2.jpg", "Image/1.jpg"]);
    expect(calls.invalidated).toEqual(["alice"]);
  });

  it("still reports an invalid path as failed", async () => {
    const result = await recycleAccountFiles("alice", ["bad/x.jpg"]);

    expect(result).toEqual({ deleted: [], failed: ["bad/x.jpg"] });
    expect(calls.forgotten).toEqual([]);
    expect(calls.invalidated).toEqual([]);
  });
});
