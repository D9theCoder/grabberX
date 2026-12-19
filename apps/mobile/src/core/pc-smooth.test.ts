import { describe, expect, it } from "vitest";
import { phoneSmoothSettings, phoneSmoothSpeed, phoneTarget } from "@grabberx/shared/lib/phone-smooth";
import { DEFAULT_INTERPOLATION } from "@grabberx/shared/lib/interpolation";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import { createCopyMemory, pcPlanOf, smoothSourceKind } from "./pc-smooth";

const item: SmoothItem = { id: "a", account: "a", path: "Video/1.mp4", version: "v", madeWith: "RIFE 4.26, 60 fps", state: "processing", progress: 0.456, left: 130, note: null, bytes: null, addedAt: 0 };
const answer = { ok: true, needed: true, duration: 12, saved: null, ai: null } as const;

describe("what the phone plays", () => {
  it("plays the saved copy, else streams, else waits for the AI engines", () => {
    expect(pcPlanOf({ ...answer, saved: "key" })).toEqual({ kind: "copy", id: "key" });
    expect(pcPlanOf(answer)).toEqual({ kind: "stream", length: 12 });
    expect(pcPlanOf({ ...answer, ai: { ready: true, item: null } })).toMatchObject({ kind: "wait", make: true });
    expect(pcPlanOf({ ...answer, ai: { ready: true, item } })).toEqual({ kind: "wait", make: false, note: "Your PC is smoothing this video: 45%, about 2 min left." });
  });

  it("plays the file itself when there is nothing to do or the PC can't", () => {
    expect(pcPlanOf({ ok: true, needed: false })).toEqual({ kind: "file", note: null });
    expect(pcPlanOf(null)).toMatchObject({ kind: "file", note: expect.stringContaining("Update grabberX") });
    expect(pcPlanOf({ ok: false, error: "Only videos can be smoothed." })).toEqual({ kind: "file", note: "Only videos can be smoothed." });
    expect(pcPlanOf({ ...answer, ai: { ready: false, item: null } })).toMatchObject({ kind: "file" });
    expect(pcPlanOf({ ...answer, ai: { ready: true, item: { ...item, state: "failed", note: "Out of memory." } } })).toEqual({ kind: "file", note: "Out of memory." });
  });
});

describe("what the phone asks for", () => {
  it("caps the frame rate at its screen's", () => {
    expect(phoneTarget("120", 60)).toBe("screen");
    expect(phoneTarget("60", 120)).toBe("60");
    expect(phoneTarget("x2", 60)).toBe("x2");
  });

  it("asks for another speed only where the PC can make it while it plays", () => {
    expect(phoneSmoothSpeed("search", true, 0.5)).toBe(0.5);
    expect(phoneSmoothSpeed("nvof", true, 2)).toBe(2);
    expect(phoneSmoothSpeed("lsfg", true, 0.5)).toBe(0.5);
    expect(phoneSmoothSpeed("rife", true, 0.5)).toBe(1);
    expect(phoneSmoothSpeed("search", false, 0.5)).toBe(1);
  });

  it("puts its choices on top of the PC's settings", () => {
    const ask = { account: "a", path: "p", method: "nvof", target: "90", match: "0", screen: "120" } as const;
    expect(phoneSmoothSettings({ ...DEFAULT_INTERPOLATION, engine: "rife", preset: "best" }, ask)).toMatchObject({ engine: "svpflow", motion: "nvof", target: "90", matchSpeed: false, preset: "best" });
  });
});

describe("the PC's saved copies on the phone", () => {
  it("tells the PC's saved copies and live smoothing from everything else", () => {
    expect(smoothSourceKind("content://com.grabberx.mobile.smoothcopy/copy/ab12/copy.mp4")).toBe("copy");
    expect(smoothSourceKind("https://pc:8443/m/api/smooth/file?key=abc-60000")).toBe("copy");
    expect(smoothSourceKind("https://pc:8443/m/api/smooth/stream?account=a&speed=2")).toBe("stream");
    expect(smoothSourceKind("content://com.grabberx.mobile.drive/file/x/v.mp4")).toBe("plain");
    expect(smoothSourceKind("https://pc:8443/m/api/media/a/Video/1.mp4")).toBe("plain");
  });

  it("remembers which copy the PC has for a short while, the newest few, and forgets one that turned out gone", () => {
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
