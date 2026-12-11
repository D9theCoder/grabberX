import { describe, expect, it } from "vitest";
import { NO_PHONE_ACCESS } from "@/lib/mobile-actions";
import type { MobileRunSummary } from "@/lib/mobile-downloads";
import { filterRuns, historyRows, historySummary, progressLines, recentRuns, retriedMessage, runLine, stopMethod } from "./runs";

const now = new Date(2026, 11, 11, 12).getTime();
const run = (id: string, patch: Partial<MobileRunSummary> = {}): MobileRunSummary => ({
  id,
  account: "alpha",
  site: "x",
  media: "all",
  status: "done",
  stepIndex: 0,
  steps: 1,
  counts: { saved: 0, skipped: 0, failed: 0 },
  position: 0,
  remote: false,
  endedAt: new Date(now - 3600_000).toISOString(),
  ...patch,
});

describe("runs", () => {
  it("says what a run downloads and where it stands", () => {
    expect(runLine(run("a", { status: "queued", position: 2, media: "images" }), now)).toBe("Images · #2 in line");
    expect(runLine(run("a", { status: "running", steps: 2, step: "videos", stepIndex: 1 }), now)).toBe("Images and videos · videos 2 of 2");
    expect(runLine(run("a", { postId: "5", simulate: true, endedAt: undefined }), now)).toBe("Post 5 · Preview");
  });

  it("shows a bar only when the site gave a total", () => {
    const progress = { bytes: 2048, bytesPerSec: 1024, itemsPerSec: 1 };
    expect(progressLines(run("a", { status: "running", progress }))).toMatchObject({ fraction: null, estimate: null });
    expect(progressLines(run("a", { status: "running", progress: { ...progress, total: 10, processed: 5 } }))?.estimate).toBe(
      "About 50% · 5 of ~10 posts",
    );
    expect(progressLines(run("a"))).toBeNull();
  });

  it("lists active runs before the last three finished ones", () => {
    const runs = [run("1"), run("2", { status: "running" }), run("3"), run("4"), run("5")];
    expect(recentRuns(runs)).toMatchObject({ active: true });
    expect(recentRuns(runs).runs.map((item) => item.id)).toEqual(["2", "1", "3", "4"]);
  });

  it("filters History and counts it", () => {
    const runs = [run("1", { status: "running" }), run("2", { status: "failed" }), run("3")];
    expect(filterRuns(runs, "finished").map((item) => item.id)).toEqual(["2", "3"]);
    expect(historySummary(runs, "all")).toBe("3 runs, 1 active");
    expect(historySummary(runs, "failed")).toBe("Failed · 1");
  });

  it("puts a heading where the day changes", () => {
    const yesterday = new Date(now - 26 * 3600_000).toISOString();
    const rows = historyRows([run("1"), run("2"), run("3", { endedAt: yesterday })], now);
    expect(rows.map((row) => (row.type === "day" ? row.title : `${row.key}${row.first ? " first" : ""}${row.last ? " last" : ""}`))).toEqual([
      "Today",
      "1 first",
      "2 last",
      "Yesterday",
      "3 first last",
    ]);
  });

  it("stops any run with Can manage runs, and only its own with Can start downloads", () => {
    const running = run("a", { status: "running" });
    expect(stopMethod(running, { ...NO_PHONE_ACCESS, canManageRuns: true })).toBe("manage");
    expect(stopMethod(running, { ...NO_PHONE_ACCESS, canDownload: true })).toBeNull();
    expect(stopMethod({ ...running, remote: true }, { ...NO_PHONE_ACCESS, canDownload: true })).toBe("own");
    expect(stopMethod({ ...running, status: "stopping" }, { ...NO_PHONE_ACCESS, canManageRuns: true })).toBeNull();
    expect(stopMethod(run("a"), { ...NO_PHONE_ACCESS, canManageRuns: true })).toBeNull();
  });

  it("says how a retry went", () => {
    expect(retriedMessage(0)).toBe("Every failed account is already queued or running.");
    expect(retriedMessage(2, 1)).toBe("Queued 2 accounts again, 1 already active.");
  });
});
