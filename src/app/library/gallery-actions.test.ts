import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  markSeenAction,
  recordOpenedAction,
  saveResumeAction,
  setFavoriteAction,
} from "@/app/library/gallery-actions";

const mocks = vi.hoisted(() => ({
  setFavorites: vi.fn(async () => {}),
  markSeen: vi.fn(async () => {}),
  recordOpened: vi.fn(async () => {}),
  saveResume: vi.fn(async () => {}),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/server/gallery-state", () => ({
  setFavorites: mocks.setFavorites,
  markSeen: mocks.markSeen,
  recordOpened: mocks.recordOpened,
  saveResume: mocks.saveResume,
}));

beforeEach(() => vi.clearAllMocks());

const NOT_A_STRING = 4 as unknown as string;

describe("gallery actions", () => {
  it("saves a favorite and a seen mark, then revalidates the library", async () => {
    expect(await setFavoriteAction("alice", ["123456", "Image/a b.jpg"], true)).toEqual({ ok: true, data: null });
    expect(await markSeenAction("alice")).toEqual({ ok: true, data: null });
    expect(mocks.setFavorites).toHaveBeenCalledWith("alice", ["123456", "Image/a b.jpg"], true);
    expect(mocks.revalidatePath.mock.calls).toEqual([
      ["/library", "layout"],
      ["/library", "layout"],
    ]);
  });

  it("records and resumes without revalidating", async () => {
    await recordOpenedAction("alice");
    await saveResumeAction("alice", "Video/1.mp4", 12, 60);
    expect(mocks.recordOpened).toHaveBeenCalledWith("alice");
    expect(mocks.saveResume).toHaveBeenCalledWith("alice", "Video/1.mp4", 12, 60);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses bad accounts, paths and numbers", async () => {
    for (const account of ["..", "src", "a/b", "", NOT_A_STRING]) {
      expect((await setFavoriteAction(account, ["1"], true)).ok).toBe(false);
      expect((await markSeenAction(account)).ok).toBe(false);
      await recordOpenedAction(account);
      await saveResumeAction(account, "Video/1.mp4", 12, 60);
    }
    for (const keys of [[], ["../x"], ["a\\b"], [""], [NOT_A_STRING], Array<string>(5001).fill("1")]) {
      expect((await setFavoriteAction("alice", keys, true)).ok).toBe(false);
    }
    expect((await setFavoriteAction("alice", ["1"], "yes" as unknown as boolean)).ok).toBe(false);
    await saveResumeAction("alice", "../1.mp4", 12, 60);
    await saveResumeAction("alice", "Image/1.jpg", 12, 60);
    await saveResumeAction("alice", "Video/1.mp4", Number.NaN, 60);
    await saveResumeAction("alice", "Video/1.mp4", 12, Number.POSITIVE_INFINITY);
    await saveResumeAction("alice", "Video/1.mp4", -1, 60);
    for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
  });

  it("reports a failed write", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.setFavorites.mockRejectedValueOnce(new Error("disk full"));
    expect(await setFavoriteAction("alice", ["1"], true)).toEqual({ ok: false, error: "Favorites couldn't be saved." });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
