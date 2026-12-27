import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { advanced, isoDay, jobSpec, profile, runStatus } from "@grabberx/shared/testing/arbitraries";
import { healthOf } from "./account-health";
import { AT_ONCE_CHOICES, AT_ONCE_MAX, atOnceChoices, atOnceIndex, parsePcLimits } from "./at-once";
import { buildCommand } from "./command";
import { pickErrorKind } from "./error-kind";
import { runSummary } from "./history-groups";
import { PHONE_ACT_BODY_BYTES, PHONE_ACTION_PERMISSION, phoneActionSchema } from "./mobile-actions";
import { classifyError, parseLine } from "./parse-line";
import { hasGap, phoneJob, phoneUpdateSpec } from "./phone-downloads";
import { ProgressTracker, progressFraction, totalEligible } from "./progress";
import { endMessage, isActiveStatus } from "./run-copy";
import { siteDef } from "./sites";
import type { ErrorKind, Run } from "./spec";
import { jobSpecSchema } from "./spec-schema";
import { NEW_FILES_CAP, staleResults, UNKNOWN_KINDS, unknownGroups, updateCheckStateSchema, updatesOverview } from "./update-check";
import type { CheckResult } from "./update-check";
import { applyUpdateLimit, describeUpdateLimit, updateLimitSchema } from "./update-limits";

const KINDS: ErrorKind[] = ["auth", "notFound", "rateLimit", "diskFull", "binaryMissing", "unsupported", "browserCheck", "unknown"];
const kind = fc.constantFrom(...KINDS);

describe("what gallery-dl prints", () => {
  const line = fc.oneof(fc.string({ unit: "grapheme", maxLength: 60 }), fc.tuple(fc.constantFrom("twitter", "download"), fc.constantFrom("debug", "info", "warning", "error"), fc.string({ maxLength: 40 })).map(([from, level, text]) => `[${from}][${level}] ${text}`));
  holds("every line that says something is read, and an error stays an error", [line, fc.constantFrom("", "\r")], (text, end) => {
    const event = parseLine("stderr", text + end);
    if (!text.trim()) return event === null;
    return event !== null && (!/^\[[^\]]+\]\[error\]/.test(text) || (event.t === "log" && event.level === "error" && event.line === text));
  }, { runs: 300, examples: [["[twitter][error] Waiting for 2 minutes until 14:32:10 (rate limit)", ""]] });

  holds("a file is saved or was here already, and its path is untouched", [fc.stringMatching(/^[A-Za-z]:\\[^\r\n#]{1,30}\.jpg$/), fc.boolean()], (path, here) => {
    const event = parseLine("stdout", here ? `# ${path}` : path);
    return event?.t === "file" && event.path === path && event.kind === (here ? "skipped" : "saved");
  });

  holds("a wait is counted in full: hours, minutes and seconds", [fc.nat(5), fc.nat(59), fc.integer({ min: 1, max: 59 })], (hours, minutes, seconds) => {
    const event = parseLine("stderr", `[twitter][info] Waiting for ${hours} hours ${minutes}min ${seconds}s until 14:32:10 (rate limit)`);
    return event?.t === "wait" && event.seconds === hours * 3600 + minutes * 60 + seconds;
  });

  holds("a number in an address or a file name is never taken for an error code", [fc.constantFrom("401", "403", "429"), fc.stringMatching(/^[a-z]{3,8}$/)], (code, name) =>
    classifyError(`[download][error] Failed to download https://cdn.example/${name}/${code}.jpg`) === null && classifyError(`[${name}][error] HttpError: '${code} Client Error'`) !== null);

  holds("the cause signing in cannot fix is the one that is told", [fc.uniqueArray(kind, { minLength: 1 })], (found) => {
    const picked = pickErrorKind(new Set(found));
    return found.includes(picked) && (picked !== "auth" || !found.some((other) => ["diskFull", "notFound", "rateLimit"].includes(other)));
  });
});

describe("the progress of a run", () => {
  const step = fc.record({ wait: fc.nat(4000), file: fc.nat(5), size: fc.integer({ min: 1, max: 9e6 }), what: fc.constantFrom("part" as const, "saved" as const, "skipped" as const) });
  holds("the bytes counted are the bytes that arrived: never twice, never less than nothing, and unfinished files not at all", [fc.array(step, { maxLength: 60 }), fc.option(fc.integer({ min: 1, max: 80 }), { nil: undefined })], (steps, total) => {
    const tracker = new ProgressTracker(0);
    if (total !== undefined) tracker.setTotal(total);
    let [now, expected] = [0, 0];
    const parts = new Map<number, number>();
    const done = new Set<number>();
    for (const { wait, file, size, what } of steps) {
      now += wait;
      if (done.has(file)) continue;
      const have = parts.get(file) ?? 0;
      if (what === "part") {
        tracker.recordPart(now, `f${file}`, size);
        parts.set(file, Math.max(have, size));
      } else if (what === "saved") {
        const whole = Math.max(size, have);
        tracker.record(now, whole, { key: `f${file}`, post: `${file % 3}` });
        // The last reading of the part file can come after the name was finished.
        tracker.recordPart(now, `f${file}`, whole);
        expected += whole;
        done.add(file);
      } else tracker.recordSkip(now, `${file % 3}`);
      const shown = tracker.snapshot(now);
      if (shown.bytesPerSec < 0 || shown.bytes < expected || (shown.etaSeconds ?? 1) < 1 || !((progressFraction(shown, false) ?? 0) < 1)) return false;
    }
    const closing = tracker.finish(now, { completed: true });
    return closing.bytes === expected && closing.done === true && (closing.total === undefined || closing.total === closing.processed) && (progressFraction(closing, true) ?? 1) === 1;
  }, { runs: 300 });

  holds("a total is promised only for a download of everything", [jobSpec], (spec) =>
    !totalEligible(spec) || (spec.site === "x" && spec.media === "all" && !spec.dateFrom && !spec.dateTo && !buildCommand(spec, { mediaRoot: "D:/m", cookies: { browser: "none" } }).some(({ argv }) => ["--range", "-T", "--post-filter", "--filesize-min"].some((flag) => argv.includes(flag)))));
});

describe("what a run says when it ends", () => {
  const run = fc.record({ status: runStatus, errorKind: fc.option(kind, { nil: undefined }), saved: fc.nat(3), failed: fc.nat(2), spec: jobSpec }).map(({ status, errorKind, saved, failed, spec }) => ({ id: "r", status, errorKind, spec, steps: [], stepIndex: 0, counts: { saved, skipped: 0, failed } }) as Run);

  holds("every failure has words, a running one has none, and only failures are shown in red", [run], (value) => {
    const message = endMessage(value, "gallery-dl.exe");
    const summary = runSummary(value);
    return (value.status !== "failed" || message?.tone === "danger") && (!isActiveStatus(value.status) || message === null) && summary.text !== "" && (summary.tone !== "danger" || value.status === "failed" || value.counts.failed > 0);
  }, { runs: 300 });

  holds("an account is unwell only after a run that failed, and one post that is gone says nothing of it", [run, fc.boolean()], (value, whole) => {
    const health = healthOf(value, whole);
    return (health === null) === !(value.status === "failed" || (value.status === "done" && value.counts.failed > 0)) && (whole || health !== "missing");
  });
});

describe("an update with a limit", () => {
  const limit = fc.oneof(
    fc.integer({ min: 1, max: 100_000 }).map((files) => ({ kind: "newest" as const, files })),
    isoDay.map((from) => ({ kind: "since" as const, from })),
    fc.tuple(isoDay, isoDay, fc.constantFrom("both", "from", "to")).map(([a, b, ends]) => ({ kind: "between" as const, ...(ends !== "to" ? { from: a < b ? a : b } : {}), ...(ends !== "from" ? { to: a < b ? b : a } : {}) })),
  );
  holds("it reaches less far and changes nothing else of the account's own settings", [jobSpec, limit], (spec, narrow) => {
    const next = applyUpdateLimit(spec, narrow);
    const rest = ({ dateFrom: _from, dateTo: _to, advanced: { range: _range, abortAfterSkipped: _abort, sincePostId: _id, sinceTime: _time, ...own }, ...others }: typeof spec) => JSON.stringify([others, own]);
    const bounded = narrow.kind === "newest" ? next.advanced.range === narrow.files && next.advanced.sincePostId === spec.advanced.sincePostId : Boolean(next.dateFrom || next.dateTo) && next.advanced.sincePostId === undefined && next.advanced.sinceTime === undefined && next.advanced.abortAfterSkipped === undefined;
    return updateLimitSchema.safeParse(narrow).success && jobSpecSchema.safeParse(next).success && rest(next) === rest(spec) && bounded && describeUpdateLimit(narrow) !== "";
  }, { runs: 200 });
  holds("dates the wrong way round are refused", [isoDay, isoDay], (a, b) => updateLimitSchema.safeParse({ kind: "between", from: a, to: b }).success === a <= b);
});

describe("a phone that downloads by itself", () => {
  const before = fc.record({ status: fc.constantFrom("done", "stopped", "failed"), saved: fc.nat(3), synced: fc.boolean(), simulate: fc.boolean(), range: fc.boolean(), stop: fc.boolean() });
  holds("an update never stops at files that are here while posts under them are missing", [profile, advanced, fc.array(before, { maxLength: 5 }), fc.boolean()], ({ site, account }, options, history, onPc) => {
    const base = { site, account, media: "all" as const, layout: { kind: "byType" as const }, simulate: false, advanced: options };
    const runs = history.map(({ status, saved, synced, simulate, range, stop }) => ({ status, saved, synced: onPc && synced, spec: { ...base, simulate, advanced: { ...options, range: range ? 5 : undefined, abortAfterSkipped: stop ? 20 : undefined } } }));
    const plan = onPc ? base : null;
    const asked = phoneUpdateSpec(plan, runs);
    const next = asked && phoneJob(asked, { root: "/m", archives: "/a", parts: "/p" }, { plan, onPc, runs, walks: [] }, true).spec;
    const real = runs.filter((run) => !run.spec.simulate && !run.synced);
    // From the oldest on: a whole download that finished fills what is missing, unless it stops at files that are here.
    const gap = [...real].reverse().reduce((missing, { status, saved, spec: { advanced: own } }) => {
      const whole = status === "done" && own.range === undefined;
      return whole ? missing && own.abortAfterSkipped !== undefined : missing || saved > 0;
    }, false);
    if (!next) return !onPc && real.length === 0;
    return (!gap || next.advanced.abortAfterSkipped === undefined) && hasGap(real, base) === gap && !next.simulate && !next.advanced.noSkip && (onPc || next.advanced.range === undefined);
  }, { runs: 500 });
});

describe("what a phone may ask", () => {
  holds("every action needs one switch, and reading or anything unknown is not an action", [fc.constantFrom(...phoneActionSchema.options.map((option) => option.shape.action.value)), fc.string({ maxLength: 12 })], (action, other) =>
    PHONE_ACTION_PERMISSION[action].startsWith("can") && !phoneActionSchema.safeParse({ action: other }).success && !phoneActionSchema.safeParse({ action, extra: 1 }).success);
  holds("a full delete request fits what the PC takes", [fc.nat(1)], () => PHONE_ACT_BODY_BYTES === 16 * 1024 && !phoneActionSchema.safeParse({ action: "files.delete", account: "a", paths: Array.from({ length: 501 }, (_, at) => `${at}`) }).success, { runs: 1 });
  holds("what the PC says it takes is used within limits, and an older PC gets the older ones", [fc.anything(), fc.integer({ min: -5, max: 900 })], (said, count) => {
    const limits = parsePcLimits(said);
    const own = parsePcLimits({ transfers: count, parallel: count });
    return limits.transfers >= 1 && limits.transfers <= AT_ONCE_MAX && limits.parallel >= 1 && limits.parallel <= AT_ONCE_MAX && (count < 1 ? own.parallel === 4 : own.parallel === Math.min(count, AT_ONCE_MAX));
  });
  holds("a slider stops at every choice, and never past what the PC takes", [fc.integer({ min: -3, max: 200 }), fc.integer({ min: -3, max: 200 })], (count, most) => {
    const choices = atOnceChoices(most);
    const at = choices[atOnceIndex(count, choices)]!;
    return choices.length > 0 && at <= Math.max(1, most) && choices.every((choice) => Math.abs(choice - count) >= Math.abs(at - count)) && AT_ONCE_CHOICES[atOnceIndex(at)] === at;
  });
});

describe("Check for updates", () => {
  const result: fc.Arbitrary<CheckResult> = fc.tuple(fc.constantFrom("Cats", "dogs", "birds", "fish"), fc.constantFrom("stale", "current", "unknown")).map(([folder, state]) => (state === "stale" ? { folder, state, newFiles: 3, more: false } : state === "current" ? { folder, state } : { folder, state: "unknown" as const, reason: "x" }));
  holds("a stale account waits, is paused or is running: in one list at most", [fc.uniqueArray(result, { selector: ({ folder }) => folder }), fc.array(fc.constantFrom("CATS", "dogs")), fc.array(fc.constantFrom("cats", "birds"))], (results, busy, paused) => {
    const state = { status: "done" as const, total: 4, checked: 4, cancelled: false, results };
    const { waiting, pausedWithNew, unknown } = updatesOverview(state, busy, paused);
    const isBusy = ({ folder }: { folder: string }) => busy.some((name) => name.toLowerCase() === folder.toLowerCase());
    return waiting.length + pausedWithNew.length === staleResults(state).filter((entry) => !isBusy(entry)).length && ![...waiting, ...pausedWithNew].some(isBusy) && unknown.length === results.filter((entry) => entry.state === "unknown").length;
  });
  holds("a result of a kind this phone doesn't know is left out, and the rest is still shown", [fc.array(fc.oneof(result, fc.record({ folder: fc.string(), state: fc.constant("later") })), { maxLength: 6 })], (results) => {
    const read = updateCheckStateSchema.safeParse({ status: "done", total: 1, checked: 1, cancelled: false, results });
    return read.success && read.data.status === "done" && read.data.results.length === results.filter(({ state }) => state !== "later").length && NEW_FILES_CAP > 0;
  });
});

holds("every account that couldn't be checked is in one group, and a reason this phone doesn't know is still shown", [fc.uniqueArray(fc.record({ folder: fc.stringMatching(/^[a-z]{1,6}$/), kind: fc.option(fc.constantFrom(...UNKNOWN_KINDS, "later"), { nil: undefined }) }), { selector: ({ folder }) => folder, maxLength: 12 })], (accounts) => {
  const read = updateCheckStateSchema.parse({ status: "done", total: 1, checked: 1, cancelled: false, at: 5, results: accounts.map(({ folder, kind }) => ({ folder, state: "unknown", reason: "x", kind })) });
  const groups = unknownGroups(read.status === "done" ? read.results.filter((result) => result.state === "unknown") : []);
  const listed = groups.flatMap(({ kind, results }) => results.map(({ folder }) => [folder, kind]));
  expect(listed.sort()).toEqual(accounts.map(({ folder, kind }) => [folder, kind === undefined || kind === "later" ? "other" : kind]).sort());
  expect(groups.every(({ title, results }) => title !== "" && results.length > 0)).toBe(true);
});

describe("dates the form takes", () => {
  holds("only real days before the year 9999", [jobSpec, fc.integer({ min: 1990, max: 9999 }), fc.integer({ min: 0, max: 13 }), fc.integer({ min: 0, max: 32 })], (spec, year, month, day) => {
    const dateTo = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const date = new Date(Date.UTC(year, month - 1, day));
    const real = year < 9999 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && month > 0;
    return jobSpecSchema.safeParse({ ...spec, dateFrom: undefined, dateTo }).success === real && siteDef(spec.site).id === spec.site;
  }, { runs: 300 });
});
