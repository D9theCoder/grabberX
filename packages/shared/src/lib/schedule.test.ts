import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nextRunAt, planSchedule } from "./schedule";

const daily = (time: string) => ({ kind: "daily" as const, time });

describe("nextRunAt across daylight saving", () => {
  const before = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "America/New_York";
  });
  afterAll(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });

  it("keeps a daily time at the same time on the clock", () => {
    // Clocks go back on 1 November 2026: 03:00 is 25 hours after 03:00.
    expect(nextRunAt(daily("03:00"), new Date("2026-10-31T07:00:00Z")).toISOString()).toBe("2026-11-01T08:00:00.000Z");
    // And forward on 14 March 2027: 23 hours.
    expect(nextRunAt(daily("03:00"), new Date("2027-03-13T08:00:00Z")).toISOString()).toBe("2027-03-14T07:00:00.000Z");
  });

  it("runs once on the morning its time doesn't exist, and once when it comes twice", () => {
    const missing = nextRunAt(daily("02:30"), new Date("2027-03-14T06:00:00Z"));
    expect(missing.toISOString()).toBe("2027-03-14T07:30:00.000Z");
    expect(nextRunAt(daily("02:30"), missing).toISOString()).toBe("2027-03-15T06:30:00.000Z");
    const twice = nextRunAt(daily("01:30"), new Date("2026-11-01T04:00:00Z"));
    expect(nextRunAt(daily("01:30"), twice).getTime() - twice.getTime()).toBeGreaterThan(24 * 3600_000);
  });

  it("counts hours as they pass for an interval", () => {
    const after = new Date("2026-11-01T04:00:00Z");
    expect(nextRunAt({ kind: "everyHours", hours: 6 }, after).getTime() - after.getTime()).toBe(6 * 3600_000);
  });
});

describe("planSchedule", () => {
  const frequency = { kind: "everyHours" as const, hours: 6 };
  const now = new Date("2026-12-16T09:00:00Z");
  const saved = (nextDueAt: string) => ({ nextDueAt, frequency: "every:6" });

  it("catches up on a pass missed while the app was closed, not on one that is only a little late", () => {
    expect(planSchedule(frequency, saved("2026-12-13T09:00:00.000Z"), now).catchUp).toBe(true);
    expect(planSchedule(frequency, saved("2026-12-16T08:58:00.000Z"), now).catchUp).toBe(false);
  });

  it("plans again from now when the frequency changed or the saved time is unusable", () => {
    const next = { nextDueAt: new Date("2026-12-16T15:00:00Z"), catchUp: false };
    expect(planSchedule(frequency, { nextDueAt: "2026-12-01T00:00:00.000Z", frequency: "every:12" }, now)).toEqual(next);
    expect(planSchedule(frequency, saved("not a date"), now)).toEqual(next);
  });
});
