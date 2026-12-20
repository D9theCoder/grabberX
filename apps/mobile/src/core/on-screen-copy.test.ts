import { describe, expect, it } from "vitest";
import { onScreenCopy } from "./on-screen-copy";

describe("onScreenCopy", () => {
  it("keeps playing from the PC when a copy is kept on the phone a moment after opening", () => {
    const opened = onScreenCopy(null, "acct/Video/a.mp4 1-2 false", null);
    const kept = onScreenCopy(opened, "acct/Video/a.mp4 1-2 false", "file:///kept/a.mp4");
    expect(kept.copy).toBeNull();
    expect(kept).toBe(opened);
  });

  it("keeps the copy it started with when another turns up", () => {
    const opened = onScreenCopy(null, "a 1", "file:///offline/a.mp4");
    expect(onScreenCopy(opened, "a 1", "file:///kept/a.mp4").copy).toBe("file:///offline/a.mp4");
  });

  it("takes what is there now for another file, version or connection", () => {
    const opened = onScreenCopy(null, "a 1 false", null);
    expect(onScreenCopy(opened, "b 1 false", "file:///kept/b.mp4").copy).toBe("file:///kept/b.mp4");
    expect(onScreenCopy(opened, "a 2 false", "file:///kept/a2.mp4").copy).toBe("file:///kept/a2.mp4");
    expect(onScreenCopy(opened, "a 1 true", "file:///kept/a.mp4").copy).toBe("file:///kept/a.mp4");
  });

  it("lets go at once of a copy that is gone while the video plays", () => {
    const opened = onScreenCopy(null, "a 1 false", "file:///kept/a.mp4");
    const cleared = onScreenCopy(opened, "a 1 false", null);
    expect(cleared.copy).toBeNull();
    // A copy saved again meanwhile waits for the next time it is opened, as any new one does.
    expect(onScreenCopy(cleared, "a 1 false", "file:///kept/a.mp4").copy).toBeNull();
  });

  it("takes the new copy at once when the one held was replaced and deleted", () => {
    const opened = onScreenCopy(null, "a 1 false", "file:///kept/a-small.mp4");
    const deleted = new Set(["file:///kept/a-small.mp4"]);
    const swapped = onScreenCopy(opened, "a 1 false", "file:///kept/a.mp4", (copy) => deleted.has(copy));
    expect(swapped.copy).toBe("file:///kept/a.mp4");
    // One still there is kept, as before.
    expect(onScreenCopy(opened, "a 1 false", "file:///kept/a.mp4", () => false).copy).toBe("file:///kept/a-small.mp4");
    // Nothing is asked while the copy is the same one.
    const asked: string[] = [];
    onScreenCopy(opened, "a 1 false", "file:///kept/a-small.mp4", (copy) => (asked.push(copy), true));
    expect(asked).toEqual([]);
  });
});
