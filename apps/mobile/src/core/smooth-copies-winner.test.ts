import { describe, expect, it } from "vitest";
import { copyFileOf, copyOfFile, losersTo, phoneCopyId, phoneCopyWanted, stepsAside, whoCanSmooth } from "./smooth-copies";
import type { CachedCopy } from "./smooth-copies";

const file = { account: "Alice", folder: "Video", filename: "1_1.mp4", v: "v1" };
const named = copyFileOf(file);
const PHONE = phoneCopyId(named);

const copy = (id: string, change: Partial<CachedCopy> = {}): CachedCopy => ({
  id,
  account: "alice",
  path: "Video/1_1.mp4",
  version: "v1",
  madeWith: "Smooth motion",
  bytes: 1000,
  addedAt: 5,
  ...change,
});

const pcAuto = copy("abc123", { played: true, addedAt: 10 });
const pcHeld = copy("abc123", { addedAt: 10 });
const phoneAuto = copy(PHONE, { played: true, addedAt: 20 });
const phoneHeld = copy(PHONE, { addedAt: 20 });
const other = copy("zzz", { played: true, path: "Video/2_2.mp4" });

describe("which smoothed copy of a video wins", () => {
  it("picks between two of the same standing by the setting and by who can smooth a video now", () => {
    expect(copyOfFile([phoneAuto, pcAuto], file, "pc")?.id).toBe("abc123");
    expect(copyOfFile([pcAuto, phoneAuto], file, "phone")?.id).toBe(PHONE);
    expect(copyOfFile([pcAuto, phoneAuto], file, "newest")?.id).toBe(PHONE);
    expect(copyOfFile([phoneHeld, pcHeld], file, "pc")?.id).toBe("abc123");
    // Copies of other videos don't count.
    expect(copyOfFile([other], file, "pc")).toBeNull();

    const base = { canSmooth: true, smoothOn: true, madeOnPc: true, away: false, hasPlain: true };
    expect(whoCanSmooth(base)).toEqual({ pc: true, phone: false });
    expect(whoCanSmooth({ ...base, away: true })).toEqual({ pc: false, phone: false });
    expect(whoCanSmooth({ ...base, madeOnPc: false })).toEqual({ pc: false, phone: true });
    expect(whoCanSmooth({ ...base, smoothOn: false })).toEqual({ pc: false, phone: false });
    expect(whoCanSmooth({ ...base, hasPlain: false, madeOnPc: false })).toEqual({ pc: false, phone: false });
    expect(whoCanSmooth({ ...base, canSmooth: false })).toEqual({ pc: false, phone: false });
  });

  it("makes a phone copy, or lets one step aside, only where the rules allow", () => {
    const both = { pc: true, phone: true };
    expect(stepsAside(phoneAuto, "pc", both)).toBe(true);
    expect(stepsAside(phoneAuto, "pc", { pc: false, phone: true })).toBe(false);
    expect(stepsAside(pcAuto, "phone", both)).toBe(true);
    expect(stepsAside(pcAuto, "phone", { pc: true, phone: false })).toBe(false);
    expect(stepsAside(pcAuto, "pc", both)).toBe(false);
    expect(stepsAside(phoneAuto, "newest", both)).toBe(false);
    // Kept on purpose never steps aside.
    expect(stepsAside(phoneHeld, "pc", both)).toBe(false);
    expect(stepsAside(pcHeld, "phone", both)).toBe(false);
    expect(stepsAside(null, "pc", both)).toBe(false);

    expect(phoneCopyWanted([], named, "pc")).toBe(true);
    expect(phoneCopyWanted([other], named, "pc")).toBe(true);
    // One cached on purpose, of either side, is the video's copy.
    expect(phoneCopyWanted([pcHeld], named, "phone")).toBe(false);
    expect(phoneCopyWanted([phoneHeld], named, "newest")).toBe(false);
    // The phone has its own already.
    expect(phoneCopyWanted([phoneAuto], named, "phone")).toBe(false);
    // The PC's kept by itself: only "Prefer PC" stops it.
    expect(phoneCopyWanted([pcAuto], named, "pc")).toBe(false);
    expect(phoneCopyWanted([pcAuto], named, "phone")).toBe(true);
    expect(phoneCopyWanted([pcAuto], named, "newest")).toBe(true);
  });

  it("removes what a new copy beats, and never one cached on purpose", () => {
    // Kept on purpose beats every copy kept by itself.
    expect(losersTo([pcHeld, phoneAuto, other], pcHeld, "phone")).toEqual([PHONE]);
    expect(losersTo([phoneHeld, pcAuto], phoneHeld, "pc")).toEqual(["abc123"]);
    expect(losersTo([phoneHeld, pcHeld], phoneHeld, "pc")).toEqual([]);
    // Kept by itself: beats the other side's only when the setting lets it.
    expect(losersTo([pcAuto, phoneAuto], pcAuto, "pc")).toEqual([PHONE]);
    expect(losersTo([pcAuto, phoneAuto], pcAuto, "newest")).toEqual([PHONE]);
    expect(losersTo([phoneAuto, pcAuto], phoneAuto, "phone")).toEqual(["abc123"]);
    expect(losersTo([phoneAuto, pcAuto], phoneAuto, "newest")).toEqual(["abc123"]);
    // Made while the setting preferred the other side: it is the one that goes.
    expect(losersTo([phoneAuto, pcAuto], phoneAuto, "pc")).toEqual([PHONE]);
    expect(losersTo([pcAuto, phoneAuto], pcAuto, "phone")).toEqual(["abc123"]);
    // An older automatic copy of the same side is replaced.
    expect(losersTo([copy("new", { played: true }), copy("old", { played: true })], copy("new", { played: true }), "phone")).toEqual(["old"]);
    // Never one cached on purpose.
    expect(losersTo([pcAuto, phoneHeld], pcAuto, "pc")).toEqual([]);
  });
});
