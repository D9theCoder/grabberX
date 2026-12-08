import { describe, expect, it } from "vitest";
import { dayGroupOf, runSummary, timeLabel } from "@/lib/history-groups";
import type { Run } from "@/lib/spec";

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
  it("counts calendar days, not 24 hour spans", () => {
    expect(dayGroupOf(new Date(2026, 11, 8, 0, 5), NOW)).toBe("Today");
    expect(dayGroupOf(new Date(2026, 11, 7, 23, 55), NOW)).toBe("Yesterday");
    expect(dayGroupOf(new Date(2026, 11, 3, 12, 0), NOW)).toBe("Earlier this week");
    expect(dayGroupOf(new Date(2026, 10, 20, 12, 0), NOW)).toBe("November 2026");
  });

  it("shows a clock time, then a weekday, then a date", () => {
    expect(timeLabel(new Date(2026, 11, 8, 9, 5), NOW)).toBe("09:05");
    expect(timeLabel(new Date(2026, 11, 5, 9, 5), NOW)).toBe("Sat");
    expect(timeLabel(new Date(2026, 10, 20, 9, 5), NOW)).toBe("Nov 20");
  });

  it("says what a run ended with", () => {
    expect(runSummary(run({}))).toEqual({ text: "Nothing new", tone: "default" });
    expect(runSummary(run({ counts: { saved: 4, skipped: 0, failed: 1 } }))).toEqual({ text: "4 saved, 1 failed", tone: "danger" });
    expect(runSummary(run({ status: "failed", errorKind: "auth" }))).toEqual({ text: "Sign-in needed", tone: "danger" });
  });
});
