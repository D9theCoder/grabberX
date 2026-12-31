import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { awayWork, nextPass, parseAway, PASS_MOST, pickAccounts } from "./away-schedule";

const HOUR = 60 * 60_000;

describe("the schedule while the PC is away", () => {
  holds("every account has its turn within a few passes, and none is asked again within six hours", [fc.integer({ min: 0, max: 100 }), fc.integer({ min: 1, max: 24 })], (count, hours) => {
    const accounts = Array.from({ length: count }, (_, index) => ({ folder: `a${index}`, at: 0 }));
    const looked: Record<string, number> = {};
    const start = Date.UTC(2027, 0, 1);
    for (let pass = 0; pass < Math.ceil(count / PASS_MOST); pass++) {
      const now = start + pass * hours * HOUR;
      const picked = pickAccounts(accounts, looked, now);
      expect(picked.length).toBeLessThanOrEqual(PASS_MOST);
      for (const folder of picked) {
        expect(now - (looked[folder] ?? 0)).toBeGreaterThanOrEqual(6 * HOUR);
        looked[folder] = now;
      }
    }
    expect(Object.keys(looked).length).toBe(count);
  });

  holds("a clock that was ahead holds no account back, and names from JavaScript itself are accounts too", [fc.constantFrom("alice", "constructor", "__proto__"), fc.nat()], (folder, ahead) => {
    const now = Date.UTC(2027, 0, 1);
    expect(pickAccounts([{ folder, at: now + ahead + 1 }], parseAway(null).looked, now)).toEqual([folder]);
  });

  holds("updates go only when the PC has a schedule, and the next pass is always ahead or a missed one", [fc.boolean(), fc.boolean(), fc.constantFrom("off" as const, "wifi" as const, "any" as const), fc.integer({ min: 1, max: 168 })], (enabled, tellNew, updates, hours) => {
    const schedule = { enabled, frequency: { kind: "everyHours" as const, hours } };
    const work = awayWork({ updates, tellNew, schedule });
    expect(work === "update").toBe(enabled && updates !== "off");
    expect(work === null).toBe(!tellNew && !(enabled && updates !== "off"));
    const now = new Date(2027, 0, 1, 12);
    expect(nextPass(schedule, {}, now).getTime()).toBeGreaterThan(now.getTime());
  });
});
