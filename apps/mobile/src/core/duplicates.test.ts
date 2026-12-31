import { describe, expect, it } from "vitest";
import { asIndexFile, scanLine, stillThere } from "./duplicates";

const file = { id: "alice/Image/1_1.jpg", account: "alice", path: "Image/1_1.jpg", kind: "image" as const, size: 2048, addedAt: 16, width: 1200, height: 800 };

describe("duplicates on the phone", () => {
  it("says where the PC's finder is, and uses the listing's entry for a file", () => {
    expect(scanLine({ state: "running", done: 0, total: 0, startedAt: 0 })).toBe("Listing the library…");
    expect(scanLine({ state: "running", done: 1204, total: 8000, startedAt: 0 })).toBe("Checking 1,204 of 8,000 files…");
    expect(scanLine({ state: "done", groups: [], files: 1, finishedAt: 0 })).toBe("No duplicates among 1 file.");
    expect(scanLine({ state: "done", groups: [{ match: "exact", files: [file, file], spare: 2048 }], files: 10, finishedAt: 0 })).toBe(
      "1 group among 10 files. Deleting the spares frees 2 KB.",
    );

    const listed = { ...file, folder: "Image", filename: "1_1.jpg", mtime: 5, v: "800-5" };
    expect(asIndexFile(file, new Map([[file.id, listed]]))).toBe(listed);
    expect(asIndexFile({ ...file, path: "1_1.jpg", id: "alice/1_1.jpg" }, new Map())).toMatchObject({ id: "alice/1_1.jpg", folder: "", filename: "1_1.jpg", kind: "image", width: 1200 });
    const copy = { ...file, id: "bob/Image/1_1.jpg", account: "bob" };
    const scan = { state: "done" as const, groups: [{ match: "exact" as const, files: [file, copy], spare: 2048 }], files: 2, finishedAt: 0 };
    expect(stillThere(scan, new Map([[file.id, listed], [copy.id, { ...listed, id: copy.id }]]))).toEqual(scan);
    // The other one is gone or another file by now: deleting "the others" could take the last copy.
    expect(stillThere(scan, new Map([[file.id, listed], [copy.id, { ...listed, id: copy.id, size: 1 }]]))).toMatchObject({ groups: [] });
    expect(asIndexFile(file, new Map())).toMatchObject({ folder: "Image", filename: "1_1.jpg" });
  });
});
