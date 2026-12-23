import { describe, expect, it } from "vitest";
import { runSummary, timeLabel } from "./history-groups";
import type { Run } from "./spec";

const NOW = new Date(2026, 11, 8, 15, 0);

function run(patch: Partial<Run>): Run {
  return {
    id: "r",
    spec: {} as Run["spec"],
    steps: [],
    status: "done",
    stepIndex: 0,
    counts: { saved: 0, skipped: 0, failed: 0 },
    ...patch,
  };
}

describe("history groups", () => {
  it("shows a clock time, then a weekday, then a date, and what a run ended with", () => {
    expect(timeLabel(new Date(2026, 11, 8, 9, 5), NOW)).toBe("09:05");
    expect(timeLabel(new Date(2026, 11, 5, 9, 5), NOW)).toBe("Sat");
    expect(timeLabel(new Date(2026, 10, 20, 9, 5), NOW)).toBe("Nov 20");

    expect(runSummary(run({}))).toEqual({ text: "Nothing new", tone: "default" });
    expect(runSummary(run({ counts: { saved: 4, skipped: 0, failed: 1 } }))).toEqual({ text: "4 saved, 1 failed", tone: "danger" });
    expect(runSummary(run({ status: "failed", errorKind: "auth" }))).toEqual({ text: "Sign-in needed", tone: "danger" });
  });
});
