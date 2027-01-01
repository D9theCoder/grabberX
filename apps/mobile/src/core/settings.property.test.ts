import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { scheduleWords } from "./settings";

describe("the updates row", () => {
  const frequency = fc.oneof(
    fc.constantFrom("00:00", "09:30").map((time) => ({ kind: "daily" as const, time })),
    fc.integer({ min: 1, max: 168 }).map((hours) => ({ kind: "everyHours" as const, hours })),
  );
  holds("says when they run, and only that they are off when they are", [fc.boolean(), frequency], (enabled, every) => {
    const words = scheduleWords({ enabled, frequency: every });
    if (!enabled) return words === "Updates off";
    if (every.kind === "daily") return words.includes(every.time);
    return every.hours === 1 ? words === "Every hour" : words.includes(`${every.hours} hours`);
  });
});
