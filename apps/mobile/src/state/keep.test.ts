import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { KeepReason } from "../core/keep";
import { KeepEngine } from "../core/keep-engine";
import type { KeepStore } from "../core/keep-engine";
import { fileKey } from "../core/file-key";
import { onPhoneAs, setKeepEngine, subscribeKept } from "./keep";

vi.mock("react", () => ({ useSyncExternalStore: () => null }));

const file = (n: number): OfflineIndexFile => ({ id: `a/${n}.jpg`, account: "a", folder: "", filename: `${n}.jpg`, kind: "image", size: 10, mtime: 0, v: "v1" });

/** An engine that finds these files on the disk, and never fetches. */
function engineWith(files: readonly OfflineIndexFile[]) {
  const store: KeepStore = {
    list: () => files.map((item) => `${fileKey(item)}.10`),
    size: () => 10,
    transfer: () => Promise.reject(new Error("nothing is fetched here")),
    copyFrom: () => Promise.reject(new Error("nothing is fetched here")),
    rename: () => {},
    remove: () => {},
    uri: (name) => name,
    freeBytes: () => 0,
  };
  const engine = new KeepEngine({ store, sourceOf: () => null });
  engine.load();
  setKeepEngine(engine);
  return engine;
}
const want = (item: OfflineIndexFile, reason: KeepReason) => ({ file: item, reason });

describe("the mark for a file on this phone", () => {
  afterEach(() => setKeepEngine(null));

  it("tells a file kept for good from one only cached because it was opened", () => {
    const [opened, pinned, favorite, account, none] = [1, 2, 3, 4, 5].map(file) as [OfflineIndexFile, OfflineIndexFile, OfflineIndexFile, OfflineIndexFile, OfflineIndexFile];
    const engine = engineWith([opened, pinned, favorite, account]);
    engine.setWanted([want(opened, "opened"), want(pinned, "pinned"), want(favorite, "favorite"), want(account, "account"), want(none, "opened")]);
    expect([opened, pinned, favorite, account, none].map(onPhoneAs)).toEqual(["cached", "kept", "kept", "kept", null]);
  });

  it("changes as soon as a cached file is kept, though nothing is fetched or deleted", async () => {
    const opened = file(1);
    const engine = engineWith([opened]);
    engine.setWanted([want(opened, "opened")]);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const heard = vi.fn();
    const unsubscribe = subscribeKept(heard);
    engine.setWanted([want(opened, "favorite")]);
    expect(onPhoneAs(opened)).toBe("kept");
    expect(heard).toHaveBeenCalled();
    unsubscribe();
  });
});
