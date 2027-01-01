import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { formatBytes, formatElapsed, formatRelative, truncateMiddle } from "./format";
import { datePresetRange } from "./form-helpers";
import { dayGroupOf, dayLabel, momentLabel, timeLabel } from "./history-groups";
import { formatDuration, compareNames } from "./post-info";
import { formatEta, formatSpeed } from "./progress";
import { clockTime } from "./request-site";
import { frequencyKey, MAX_INTERVAL_HOURS, nextRunAt, passNotification, planSchedule } from "./schedule";
import type { ScheduleFrequency } from "./schedule";
import { formatLeft } from "./smooth-cache";
import { compareViews, parseViewScore, SITTING_MS, viewed, viewScoreAt } from "./view-score";

const HOUR = 3_600_000;
const two = (value: number) => String(value).padStart(2, "0");
const moment = fc.date({ min: new Date("2020-01-01"), max: new Date("2035-01-01"), noInvalidDate: true });
const time = fc.tuple(fc.nat(23), fc.nat(59)).map(([hours, minutes]) => `${two(hours)}:${two(minutes)}`);
const frequency: fc.Arbitrary<ScheduleFrequency> = fc.oneof(
  time.map((at) => ({ kind: "daily" as const, time: at })),
  fc.integer({ min: 1, max: MAX_INTERVAL_HOURS }).map((hours) => ({ kind: "everyHours" as const, hours })),
);

describe("automatic updates", () => {
  holds("the next time is always ahead, and never further off than its own interval", [frequency, moment], (every, now) => {
    const wait = nextRunAt(every, now).getTime() - now.getTime();
    // A day has 25 hours when the clocks go back.
    return wait > 0 && wait <= (every.kind === "daily" ? 25 : every.hours) * HOUR;
  }, { runs: 300 });

  holds("whatever was saved, updates go on by the next regular time: a clock that was ahead can't stop them", [frequency, moment, fc.oneof(moment.map((date) => date.toISOString()), fc.constantFrom("", "soon")), fc.boolean()], (every, now, nextDueAt, same) => {
    const { nextDueAt: due, catchUp } = planSchedule(every, { nextDueAt, frequency: same ? frequencyKey(every) : "daily:other" }, now);
    return due.getTime() <= nextRunAt(every, now).getTime() && (same || !catchUp) && (!catchUp || due.getTime() < now.getTime());
  }, { runs: 300 });

  holds("planning again changes nothing", [frequency, moment], (every, now) => {
    const { nextDueAt } = planSchedule(every, {}, now);
    return planSchedule(every, { nextDueAt: nextDueAt.toISOString(), frequency: frequencyKey(every) }, now).nextDueAt.getTime() === nextDueAt.getTime();
  });

  holds("a failure is always told, and a quiet pass never", [fc.nat(5), fc.nat(5), fc.nat(5), fc.nat(2)], (saved, accounts, failed, authFailed) => {
    const text = passNotification({ saved, accounts, failed, authFailed });
    return failed > 0 ? text!.startsWith("Update failed") : saved > 0 ? text!.startsWith(`${saved} new file`) : text === null;
  });
});

describe("most viewed", () => {
  const score = fc.oneof(fc.double({ min: 0, max: 50, noNaN: true }), fc.integer({ min: 0, max: 5000 }).map((value) => value / 1000));
  holds("the order has an answer for any three albums", [score, score, score], (a, b, c) => {
    const [ab, bc, ac] = [compareViews(a, b), compareViews(b, c), compareViews(a, c)].map(Math.sign) as [number, number, number];
    return ab === -Math.sign(compareViews(b, a)) && !(ab <= 0 && bc <= 0 && ac > 0) && !(ab === 0 && bc === 0 && ac !== 0);
  }, { runs: 2000, examples: [[0, 0.006, 0.012]] });

  holds("a score only falls by itself, and a visit in one sitting adds nothing", [score, fc.nat(1e9), fc.nat(1e9)], (value, at, later) => {
    const views = { score: value, at, lastAt: at };
    const again = viewed(views, at + (later % SITTING_MS));
    return viewScoreAt(views, at + later) <= value && viewScoreAt(views, at + later) >= 0 && again.score === value && viewed(views, at + SITTING_MS + later).score >= 1;
  });

  holds("what is saved is read back, and anything else is no score", [score, fc.nat(1e9), fc.jsonValue()], (value, at, junk) => {
    const read = parseViewScore(junk);
    return JSON.stringify(parseViewScore({ score: value, at, lastAt: at })) === JSON.stringify({ score: value, at, lastAt: at }) && (read === undefined || read.score >= 0);
  });
});

describe("one day and one moment in words", () => {
  holds("a day always has its year, and a moment has it only when the year is another one", [moment, moment], (at, now) => {
    const words = momentLabel(at, now);
    const year = String(at.getFullYear());
    return dayLabel(at).endsWith(`, ${year}`) && words.includes(`, ${year},`) === (at.getFullYear() !== now.getFullYear()) && /, \d\d:\d\d$/.test(words);
  });
});

describe("numbers as people read them", () => {
  const size = fc.oneof(fc.double({ min: 0, max: 1e15, noNaN: true }), fc.integer({ min: 0, max: 4 }).chain((power) => fc.integer({ min: -2000, max: 2000 }).map((off) => Math.max(0, 1024 ** power + off / 10))));

  holds("a size never reads 1024 of a unit: it goes on to the next", [size], (bytes) => {
    const [amount, speed] = [formatBytes(bytes), formatSpeed(bytes)].map((text) => Number(text.split(" ")[0]));
    return amount! < 1024 && (speed! < 1024 || bytes >= 1024 ** 4 - 1e9);
  }, { runs: 1000, examples: [[1_048_575], [1023.6], [1024 ** 3 - 1]] });

  holds("a clock never reads 60 seconds or 60 minutes", [fc.double({ min: 0, max: 400_000, noNaN: true })], (seconds) =>
    [formatDuration(seconds), formatElapsed(seconds * 1000), formatEta(seconds), formatLeft(seconds)].every((text) => !/:60|\b60 min/.test(text)), { runs: 500, examples: [[59.7], [3599.6], [3570]] });

  holds("how long ago never goes back as time goes on, and never reads 0", [fc.nat(400 * 24 * 60)], (minutes) => {
    const now = new Date("2026-12-01T12:00:00Z");
    const text = formatRelative(new Date(now.getTime() - minutes * 60_000).toISOString(), now);
    return minutes === 0 ? text === "just now" : /^[1-9]\d* (minute|hour|day|month|year)s? ago$/.test(text) && text.startsWith("1 ") === !/s ago$/.test(text);
  }, { runs: 300 });

  holds("cut text keeps its beginning and end and fits", [fc.string({ unit: "grapheme-ascii", maxLength: 80 }), fc.integer({ min: 0, max: 40 })], (text, max) => {
    const cut = truncateMiddle(text, max);
    return cut.length <= max && (text.length > max || max === 0 || cut === text) && (cut === text || cut.split("…").every((part) => text.includes(part)));
  });

  holds("a time a wait ends is never one that is still to come", [moment], (at) => {
    const label = clockTime(at.getTime());
    const shown = new Date(at);
    shown.setHours(Number(label.slice(0, 2)), Number(label.slice(3)), 0, 0);
    return Math.abs(shown.getTime() - at.getTime()) > 12 * HOUR || shown.getTime() >= at.getTime();
  });

  holds("names have one order, however they are listed", [fc.uniqueArray(fc.stringMatching(/^[a-z1-9_]{1,6}$/), { minLength: 2, maxLength: 8 })], (names) =>
    [...names].sort(compareNames).join() === [...names].reverse().sort(compareNames).join() && compareNames("2_1", "10_1") < 0);
});

describe("days", () => {
  holds("today is today until midnight, whatever the hour", [moment, fc.integer({ min: 0, max: 10 })], (now, days) => {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 23, 59);
    const group = dayGroupOf(at, now);
    return group === (days === 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "Earlier this week" : group) && (days < 7 || /^[A-Z][a-z]+ \d{4}$/.test(group)) && /^\d\d:\d\d$/.test(timeLabel(at, now)) === days <= 1;
  });

  holds("a ready-made range starts in the past and is written in this PC's days", [moment], (now) => {
    const today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
    const custom = datePresetRange("custom", now);
    return custom.dateTo === today && custom.dateFrom! < today && datePresetRange("year", now).dateFrom! <= today && datePresetRange("30d", now).dateFrom === custom.dateFrom && Object.keys(datePresetRange("all", now)).length === 0;
  });
});
