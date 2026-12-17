import { describe, expect, it } from "vitest";
import { firstFileDue, SHOW_UP_MS } from "./first-file-ask";
import type { FirstFileAsk } from "./first-file-ask";

const ask = (runId: string, at = 0): FirstFileAsk => ({ runId, folder: runId, here: false, at });

describe("firstFileDue", () => {
  it("asks once a running update has saved a file", () => {
    expect(firstFileDue([ask("a")], [{ id: "a", status: "running", saved: 0 }], 1)).toEqual({ due: null, gone: [] });
    expect(firstFileDue([ask("a")], [{ id: "a", status: "running", saved: 1 }], 1)).toEqual({ due: ask("a"), gone: [] });
  });

  it("waits while queued, and drops a run that ended or never showed up", () => {
    expect(firstFileDue([ask("a")], [{ id: "a", status: "queued", saved: 0 }], SHOW_UP_MS * 2).gone).toEqual([]);
    expect(firstFileDue([ask("a")], [{ id: "a", status: "done", saved: 3 }], 1)).toEqual({ due: null, gone: ["a"] });
    expect(firstFileDue([ask("a")], [], SHOW_UP_MS - 1).gone).toEqual([]);
    expect(firstFileDue([ask("a")], [], SHOW_UP_MS + 1).gone).toEqual(["a"]);
  });
});
