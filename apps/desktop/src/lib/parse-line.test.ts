import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyError, parseLine } from "@grabberx/shared/lib/parse-line";
import type { ErrorKind, RunEvent } from "@grabberx/shared/lib/spec";

const FIXTURES = fileURLToPath(new URL("./__fixtures__/", import.meta.url));
const fixtureFiles = readdirSync(FIXTURES).filter((file) => file.endsWith(".txt"));
const streamOf = (file: string) => (file.includes(".stdout.") ? "stdout" : "stderr");
const linesOf = (file: string) =>
  readFileSync(join(FIXTURES, file), "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
const eventsOf = (file: string): RunEvent[] =>
  linesOf(file)
    .map((line) => parseLine(streamOf(file), line))
    .filter((event): event is RunEvent => event !== null);
const file = (kind: "saved" | "skipped", path: unknown) => ({ t: "file", kind, path });
const log = (level: string, line: string) => ({ t: "log", level, line });
const wait = (seconds: number) => ({ t: "wait", reason: "rateLimit", seconds, attempt: 0, of: 0 });

describe("fixtures of captured gallery-dl output", () => {
  it("parses every line of every fixture", () => {
    expect(fixtureFiles.length).toBeGreaterThanOrEqual(10);
    for (const name of fixtureFiles) {
      for (const line of linesOf(name)) {
        const event = parseLine(streamOf(name), line);
        expect(event, `${name}: ${line}`).not.toBeNull();
        expect(["status", "file", "log", "wait"]).toContain(event?.t);
      }
    }
  });

  it("reads downloaded, skipped, simulated (bare filenames) and video files", () => {
    const folder = "C:\\Users\\user\\AppData\\Local\\Temp\\opencode\\gdlfix\\dl\\username\\Image\\";
    const ids = ["2117972873772179592_2.jpg", "2116525825579430345_2.jpg"];
    expect(eventsOf("x-download.stdout.txt")).toEqual(ids.map((id) => file("saved", `${folder}${id}`)));
    const skipped = file("skipped", expect.stringMatching(/^[^#].*_2\.jpg$/));
    expect(eventsOf("x-skip.stdout.txt")).toEqual([skipped, skipped]);
    expect(eventsOf("x-simulate.stdout.txt")).toEqual(ids.map((id) => file("skipped", id)));
    expect(eventsOf("x-video.stdout.txt")).toEqual([expect.objectContaining({ path: expect.stringMatching(/_1\.mp4$/) })]);
  });

  it("parses the info lines gallery-dl writes to stderr", () => {
    expect(eventsOf("x-download.stderr.txt").map((event) => event.t)).toEqual(["log", "log"]);
    expect(eventsOf("x-simulate.stderr.txt")).toEqual([log("info", "[cookies][info] Extracted 129 cookies from Firefox")]);
    expect(eventsOf("x-rate-limit-unverified.stderr.txt")[0]).toEqual(wait(120));
  });

  // "unverified" fixtures were written by hand rather than captured.
  it.each<[string, number, string | null, ErrorKind]>([
    ["x-error-notfound.stderr.txt", 1, "error", "notFound"],
    ["x-rate-limit-unverified.stderr.txt", 1, "warning", "rateLimit"],
    ["x-auth-error-unverified.stderr.txt", 1, "error", "auth"],
    ["x-disk-full-unverified.stderr.txt", 0, null, "diskFull"],
  ])("classifies the error in %s", (name, index, level, kind) => {
    const event = eventsOf(name)[index]!;
    expect(event.t).toBe("log");
    if (event.t !== "log") return;
    if (level) expect(event.level).toBe(level);
    expect(classifyError(event.line)).toBe(kind);
    expect(classifyError(linesOf(name)[index]!)).toBe(kind);
  });
});

describe("parseLine", () => {
  it("ignores blank lines and strips a trailing carriage return", () => {
    for (const [stream, line] of [["stdout", ""], ["stdout", "\r"], ["stderr", "   "]] as const) {
      expect(parseLine(stream, line)).toBeNull();
    }
    expect(parseLine("stdout", "D:/x/a_1.jpg\r")).toEqual(file("saved", "D:/x/a_1.jpg"));
  });

  it.each([
    ["Waiting for 31 seconds until 10:00:00 (429 Too Many Requests)", 31],
    ["Waiting for 2 minutes until 14:32:10 (rate limit)", 120],
    ["Waiting for 1h 5min until 15:00:00 (rate limit)", 3900],
    ["Waiting for 1 hour 5 minutes until 15:00:00 (rate limit)", 3900],
    ["Waiting for 90s until 10:00:00 (rate limit)", 90],
    ["Waiting for 45 sec until 10:00:00 (429)", 45],
  ])("reads the wait in %j", (message, seconds) => {
    expect(parseLine("stderr", `[twitter][info] ${message}`)).toEqual(wait(seconds));
  });

  it.each([
    ["info", "Traceback (most recent call last):"],
    // A wait that is implausibly long, counted in days, of unknown length, about something else, or an error.
    ["warning", "[twitter][warning] Waiting for 2 days until 10:00:00 (rate limit)"],
    ["warning", "[twitter][warning] Waiting for 1 day 5 hours until 10:00:00 (rate limit)"],
    ["warning", "[twitter][warning] Waiting for a while until 10:00:00 (rate limit)"],
    ["info", "[twitter][info] Waiting for 5 seconds until 10:00:00 (proxy)"],
    ["error", "[twitter][error] Waiting for 2 minutes until 14:32:10 (rate limit)"],
  ])("keeps a %s line as a log: %j", (level, line) => {
    expect(parseLine("stderr", line)).toEqual(log(level, line));
  });
});

describe("classifyError", () => {
  it.each<[ErrorKind | null, string[]]>([
    [
      "auth",
      [
        "[twitter][error] AuthRequired: authenticated cookies needed to access this timeline",
        "[twitter][error] AuthenticationError: Invalid login credentials",
        "[twitter][error] AuthorizationError: Invalid or expired cookies",
        "[twitter][error] Authentication required",
        "[twitter][error] auth required for this timeline",
        "[twitter][error] auth",
        "[twitter][error] Unauthorized",
        "[twitter][error] unauthenticated request",
        "[twitter][info] Please log in again",
        "[cookies][warning] cookies needed for this timeline",
        "[twitter][warning] '401 Unauthorized' for 'https://x.com/i/api/graphql/x'",
        "[twitter][warning] '403 Forbidden' for 'https://x.com/i/api/graphql/x'",
      ],
    ],
    [
      "notFound",
      [
        "[twitter][error] NotFoundError: Requested user could not be found",
        "[twitter][error] This account does not exist",
        "[twitter][error] Account suspended",
        // The unambiguous cause outranks a lookalike word.
        "[twitter][error] NotFoundError: could not be found (author: @someone)",
        "[twitter][error] 403 Forbidden: this account does not exist",
      ],
    ],
    ["rateLimit", ["[twitter][warning] '429 Too Many Requests' for 'https://x.com/x'", "[twitter][info] rate limit reached"]],
    [
      "diskFull",
      [
        "[download][error] OSError: [Errno 28] No space left on device",
        "[download][error] Disk full while writing",
        "[download][error] No space left on device (auth token cache)",
      ],
    ],
    [
      null,
      [
        "[twitter][error] no cookies needed here",
        "[twitter][error] Failed to download https://pbs.twimg.com/media/403.jpg",
        "[twitter][error] Failed to fetch https://x.com/i/api/graphql/401/abc",
        "[cookies][info] Extracted 129 cookies from Firefox",
        "[twitter][error] Failed to download https://pbs.twimg.com/media/x.jpg",
        // The old rule was /auth|log ?in/, so every one of these told the user to sign in again.
        "[twitter][error] Unable to retrieve Tweets from this timeline (author: @someone)",
        "[twitter][error] authority check failed",
        "[twitter][error] authored by @someone",
        "[twitter][info] blogin is not a word",
        "[twitter][info] plugin loaded",
      ],
    ],
  ])("reads these lines as %s", (kind, lines) => {
    for (const line of lines) expect(classifyError(line), line).toBe(kind);
  });
});
