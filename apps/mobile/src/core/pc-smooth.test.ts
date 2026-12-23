import { describe, expect, it } from "vitest";
import { createCopyMemory, pcPlanOf, smoothSourceKind } from "./pc-smooth";

const answer = { ok: true, needed: true, duration: 12, saved: null } as const;

describe("what the phone plays", () => {
  it("plays the saved copy, else streams, else the file itself", () => {
    expect(pcPlanOf({ ...answer, saved: "key" })).toEqual({ kind: "copy", id: "key" });
    expect(pcPlanOf(answer)).toEqual({ kind: "stream", length: 12 });

    expect(pcPlanOf({ ok: true, needed: false })).toEqual({ kind: "file", note: null });
    expect(pcPlanOf(null)).toMatchObject({ kind: "file", note: expect.stringContaining("Update grabberX") });
    expect(pcPlanOf({ ok: false, error: "Only videos can be smoothed." })).toEqual({ kind: "file", note: "Only videos can be smoothed." });
  });
});

describe("the PC's saved copies on the phone", () => {
  it("tells the PC's copies and live smoothing from everything else, and remembers its copies for a short while", () => {
    expect(smoothSourceKind("content://com.grabberx.mobile.smoothcopy/copy/ab12/copy.mp4")).toBe("copy");
    expect(smoothSourceKind("https://pc:8443/m/api/smooth/file?key=abc-60000")).toBe("copy");
    expect(smoothSourceKind("https://pc:8443/m/api/smooth/stream?account=a&speed=2")).toBe("stream");
    expect(smoothSourceKind("content://com.grabberx.mobile.drive/file/x/v.mp4")).toBe("plain");
    expect(smoothSourceKind("https://pc:8443/m/api/media/a/Video/1.mp4")).toBe("plain");

    const memory = createCopyMemory({ freshMs: 1000, most: 2 });
    memory.remember("a", "copy-a", 0);
    expect(memory.recent("a", 999)).toBe("copy-a");
    expect(memory.recent("a", 1000)).toBeNull();
    memory.remember("b", "copy-b", 10);
    memory.remember("c", "copy-c", 20);
    memory.remember("d", "copy-d", 30);
    expect([memory.recent("b", 40), memory.recent("c", 40), memory.recent("d", 40)]).toEqual([null, "copy-c", "copy-d"]);
    memory.remember("c", null, 50);
    expect(memory.recent("c", 60)).toBeNull();
  });
});
