import { describe, expect, it } from "vitest";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import { applyChanges, changesBetween } from "@/lib/gallery-changes";

const item = (path: string, size = 1): GalleryItem => ({ path, name: path.split("/").at(-1)!, size, mtimeMs: 1, addedAt: 1, kind: "image" });
const meta = { dimensions: { "a.jpg": [1, 1] as [number, number] }, durations: {} };

describe("account page changes", () => {
  it("lead from one list to the next", () => {
    const before = [item("a.jpg"), item("b.jpg"), item("c.jpg")];
    const after = [item("b.jpg", 9), item("c.jpg"), item("d.jpg")];
    const changes = changesBetween(before, after);
    expect(changes).toEqual({ items: [item("b.jpg", 9), item("d.jpg")], removed: ["a.jpg"] });
    const next = applyChanges({ token: "1", items: before, meta }, { token: "2", base: "1", ...changes, meta: { dimensions: { "d.jpg": [2, 2] }, durations: {} } });
    expect(next?.items.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual(after);
    expect(next?.meta.dimensions["d.jpg"]).toEqual([2, 2]);
  });

  it("keep the same list when no file changed", () => {
    const items = [item("a.jpg")];
    expect(applyChanges({ token: "1", items, meta }, { token: "2", base: "1", items: [], removed: [], meta: { dimensions: {}, durations: {} } })?.items).toBe(items);
  });

  it("are refused from another list, and a whole list replaces any", () => {
    const files = { token: "1", items: [item("a.jpg")], meta };
    const change = { token: "3", items: [item("z.jpg")], removed: [], meta };
    expect(applyChanges(files, { ...change, base: "2" })).toBeNull();
    expect(applyChanges(files, change)).toEqual({ token: "3", items: [item("z.jpg")], meta });
  });
});
