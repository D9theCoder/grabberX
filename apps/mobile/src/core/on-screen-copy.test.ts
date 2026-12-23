import { describe, expect, it } from "vitest";
import { onScreenCopy } from "./on-screen-copy";

describe("onScreenCopy", () => {
  it("keeps the copy it started with, until that is gone or was replaced", () => {
    {
      const opened = onScreenCopy(null, "a 1", "file:///offline/a.mp4");
      expect(onScreenCopy(opened, "a 1", "file:///kept/a.mp4").copy).toBe("file:///offline/a.mp4");
    }

    {
      const opened = onScreenCopy(null, "a 1 false", "file:///kept/a.mp4");
      const cleared = onScreenCopy(opened, "a 1 false", null);
      expect(cleared.copy).toBeNull();
      // A copy saved again meanwhile waits for the next time it is opened, as any new one does.
      expect(onScreenCopy(cleared, "a 1 false", "file:///kept/a.mp4").copy).toBeNull();
    }

    {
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
    }
  });
});
