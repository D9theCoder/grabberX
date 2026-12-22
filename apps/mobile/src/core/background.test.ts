import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackgroundRun, keepsUp, keepWork, noteOf, Patience, thumbWork } from "./background";
import type { SavingNote, Work } from "./background";
import { DEFAULT_KEEP } from "./keep";
import type { KeepSnapshot } from "./keep-engine";
import { INITIAL_THUMBS, NO_THUMBS, saveAllThumbs } from "./thumb-engine";

const KEEP: KeepSnapshot = { held: 0, bytes: 0, openedHeld: 0, openedBytes: 0, wanted: 0, missing: 0, unavailable: 0, resting: 0, outdated: false, current: null, waiting: null };
const ALL = saveAllThumbs(NO_THUMBS);

describe("what is still being saved", () => {
  it("is thumbnails while some are missing, as far as they can come now", () => {
    const some = { ...INITIAL_THUMBS, done: 1200, total: 8000 };
    expect(thumbWork({ ...some, working: true }, ALL)).toEqual({ working: true, trouble: false, line: "1,200 of 8,000 thumbnails", done: 1200, total: 8000 });
    expect(thumbWork({ ...some, waiting: "pc" }, ALL)).toMatchObject({ working: false, trouble: true });
    expect(thumbWork(some, NO_THUMBS)).toBeNull();
    for (const waiting of ["battery", "charging", "unmetered", "storage", "outdated"] as const) expect(thumbWork({ ...some, waiting }, ALL)).toBeNull();
    expect(thumbWork({ ...some, done: 7990, failed: 10 }, ALL)).toBeNull();
  });

  it("is kept files that can come now, not those with no source or that failed", () => {
    const some = { ...KEEP, wanted: 10, missing: 4 };
    expect(keepWork({ ...some, current: "1.jpg" }, false)).toEqual({ working: true, line: "6 of 10 kept files", done: 6, total: 10 });
    expect(keepWork(some, false)).toMatchObject({ working: false });
    expect(keepWork(some, true)).toBeNull();
    expect(keepWork({ ...some, unavailable: 3, resting: 1 }, false)).toBeNull();
    expect(keepWork({ ...some, waiting: "storage" }, false)).toBeNull();
  });

  it("is said in one line, with the bar of the first that has one", () => {
    const works: Work[] = [{ working: true, line: "A smoothed video" }, { working: true, line: "6 of 10 kept files", done: 6, total: 10 }];
    expect(noteOf(works)).toEqual({ text: "A smoothed video, 6 of 10 kept files", done: 6, total: 10 });
    expect(noteOf(works.slice(0, 1))).toEqual({ text: "A smoothed video", done: 0, total: 0 });
  });

  it("is looked for with the app closed only where something was chosen", () => {
    expect(keepsUp({ thumbs: NO_THUMBS, keep: DEFAULT_KEEP })).toBe(false);
    expect(keepsUp({ thumbs: ALL, keep: DEFAULT_KEEP })).toBe(true);
    expect(keepsUp({ thumbs: NO_THUMBS, keep: { ...DEFAULT_KEEP, pinned: { "a/1.jpg": 1 } } })).toBe(true);
  });
});

describe("Patience", () => {
  it("waits a moment between files and longer for a PC that is busy, from the last thing that came", () => {
    const patience = new Patience(0, 60_000);
    expect(patience.goOn([{ working: true, line: "" }], 100_000)).toBe(true);
    expect(patience.goOn([], 104_000)).toBe(true);
    expect(patience.goOn([], 106_000)).toBe(false);
    expect(patience.goOn([{ working: false, line: "" }], 150_000)).toBe(true);
    expect(patience.goOn([{ working: false, line: "" }], 161_000)).toBe(false);
  });
});

describe("BackgroundRun", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  function world(first: Work[]) {
    const now = { works: first, lets: true };
    const said: SavingNote[] = [];
    const shell = {
      begin: vi.fn((note: SavingNote) => {
        said.push(note);
        return now.lets;
      }),
      tell: vi.fn((note: SavingNote) => void said.push(note)),
      end: vi.fn(),
    };
    const onEnd = vi.fn();
    return { now, said, shell, onEnd, run: new BackgroundRun({ shell, works: () => now.works, onEnd }) };
  }
  const work = (done: number): Work => ({ working: true, line: `${done} of 9`, done, total: 9 });

  it("goes on until nothing is left, and says how far it is only when that changed", async () => {
    const { now, said, shell, onEnd, run } = world([work(1)]);
    expect(run.leave()).toBe(true);
    const ended = run.ended();
    vi.advanceTimersByTime(10_000);
    expect(shell.tell).not.toHaveBeenCalled();
    now.works = [work(5)];
    vi.advanceTimersByTime(2000);
    expect(said.map(({ done }) => done)).toEqual([1, 5]);
    now.works = [];
    vi.advanceTimersByTime(8000);
    expect(run.on).toBe(false);
    expect(shell.end).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    await ended;
  });

  it("doesn't start with nothing to save, for a PC that is away, or where Android refuses", () => {
    const { now, shell, run } = world([]);
    expect(run.leave()).toBe(false);
    now.works = [{ working: false, trouble: true, line: "" }];
    expect(run.leave()).toBe(false);
    expect(shell.begin).not.toHaveBeenCalled();
    now.works = [work(1)];
    now.lets = false;
    expect(run.leave()).toBe(false);
    expect(run.on).toBe(false);
  });
});
