import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyError, parseLine, isFailedTry } from "@grabberx/shared/lib/parse-line";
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
  it("parses every line of every fixture, the files as well as the info lines", () => {
    expect(fixtureFiles.length).toBeGreaterThanOrEqual(10);
    for (const name of fixtureFiles) {
      for (const line of linesOf(name)) {
        const event = parseLine(streamOf(name), line);
        expect(event, `${name}: ${line}`).not.toBeNull();
        expect(["status", "file", "log", "wait"]).toContain(event?.t);
      }
    }

    const folder = "C:\\Users\\user\\AppData\\Local\\Temp\\opencode\\gdlfix\\dl\\username\\Image\\";
    const ids = ["2117972873772179592_2.jpg", "2116525825579430345_2.jpg"];
    expect(eventsOf("x-download.stdout.txt")).toEqual(ids.map((id) => file("saved", `${folder}${id}`)));
    const skipped = file("skipped", expect.stringMatching(/^[^#].*_2\.jpg$/));
    expect(eventsOf("x-skip.stdout.txt")).toEqual([skipped, skipped]);
    expect(eventsOf("x-simulate.stdout.txt")).toEqual(ids.map((id) => file("skipped", id)));
    expect(eventsOf("x-video.stdout.txt")).toEqual([expect.objectContaining({ path: expect.stringMatching(/_1\.mp4$/) })]);

    expect(eventsOf("x-download.stderr.txt").map((event) => event.t)).toEqual(["log", "log"]);
    expect(eventsOf("x-simulate.stderr.txt")).toEqual([log("info", "[cookies][info] Extracted 129 cookies from Firefox")]);
    expect(eventsOf("x-rate-limit-unverified.stderr.txt")[0]).toEqual(wait(120));

    for (const [stream, line] of [["stdout", ""], ["stdout", "\r"], ["stderr", "   "]] as const) {
      expect(parseLine(stream, line)).toBeNull();
    }
    expect(parseLine("stdout", "D:/x/a_1.jpg\r")).toEqual(file("saved", "D:/x/a_1.jpg"));
  });

  it("takes Instagram's way of refusing a sign-in for one, whichever page it sends to", () => {
    for (const [page, path] of [["login", "/accounts/login/"], ["challenge", "/challenge/"], ["home", "/"]]) {
      expect(classifyError(`[instagram][error] HTTP redirect to ${page} page (https://www.instagram.com${path})`)).toBe("auth");
    }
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
  it.each([
    ["info", "Traceback (most recent call last):"],
    // A wait that is implausibly long, counted in days, of unknown length, about something else, or an error.
    ["warning", "[twitter][warning] Waiting for 2 days until 10:00:00 (rate limit)"],
    ["warning", "[twitter][warning] Waiting for 1 day 5 hours until 10:00:00 (rate limit)"],
    ["warning", "[twitter][warning] Waiting for a while until 10:00:00 (rate limit)"],
  ])("keeps a %s line as a log: %j", (level, line) => {
    expect(parseLine("stderr", line)).toEqual(log(level, line));
  });
});

it("tells one try at a file from a file that failed", () => {
  for (const line of ["[downloader.ytdl][error] Cannot import module 'yt_dlp'", "[downloader.http][error] HTTPError: 403 (1/5)"]) expect(isFailedTry(line)).toBe(true);
  for (const line of ["[download][error] Failed to download a.mp4", "[instagram][error] HTTP redirect to login page", "[downloader.http][warning] Timeout"]) expect(isFailedTry(line)).toBe(false);
});
