import { isTakenLine } from "./account-id";
import type { ErrorKind, RunEvent } from "./spec";

const LOG_LINE = /^\[[^\]]+\]\[(debug|info|warning|error)\] ?(.*)$/;
const WAIT_LINE = /^Waiting for (.+?) until \d{1,2}:\d{2}:\d{2} \((.+)\)$/;
const RATE_LIMIT_REASON = /\brate ?limits?\b|\b429\b/i;
const DURATION_PART = /(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/gi;

export function parseLine(stream: "stdout" | "stderr", rawLine: string): RunEvent | null {
  const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
  if (!line.trim()) return null;
  return stream === "stdout" ? parseStdout(line) : parseStderr(line);
}

function parseStdout(line: string): RunEvent {
  const skipped = line.startsWith("# ");
  return { t: "file", kind: skipped ? "skipped" : "saved", path: skipped ? line.slice(2) : line };
}

function parseStderr(line: string): RunEvent {
  const [, level = "info", message = ""] = LOG_LINE.exec(line) ?? [];
  // A wait is a progress hint. An error line has to stay an error: the queue counts failed files and
  // picks the run's errorKind from log/error events, so hiding one behind a countdown loses the cause.
  const wait = level === "error" ? null : parseWait(message);
  return wait ?? { t: "log", level: level === "error" || level === "warning" ? level : "info", line };
}

/** `[twitter][info] Waiting for 2 minutes until 14:32:10 (rate limit)` */
function parseWait(message: string): RunEvent | null {
  const match = WAIT_LINE.exec(message);
  if (!match || !RATE_LIMIT_REASON.test(match[2]!)) return null;
  const seconds = durationSeconds(match[1]!);
  return seconds === null ? null : { t: "wait", reason: "rateLimit", seconds, attempt: 0, of: 0 };
}

/** Sums every "<n> <unit>" part, so "1h 5min", "2 minutes", "31 seconds" and "45s" all read. */
function durationSeconds(text: string): number | null {
  // Units the parts below cannot add up: summing only the hours of "1 day 5 hours" would hide 24 of 29.
  if (/\b(?:days?|weeks?)\b/i.test(text)) return null;
  let total = 0;
  for (const [, value, unit] of text.matchAll(DURATION_PART)) {
    const first = unit![0]!.toLowerCase();
    total += Number(value) * (first === "h" ? 3600 : first === "m" ? 60 : 1);
  }
  // A day-long wait means the line was not a backoff message; better a plain log line than a bogus clock.
  return total <= 0 || total > 86400 ? null : total;
}

/**
 * Most specific first. A 403 page can still say the account does not exist, and the cheapest mistake
 * to make is telling the user to sign in again for a problem that signing in cannot fix.
 *
 * The status codes are guarded so a URL path or a file name (".../403.jpg") cannot read as one.
 */
const ERROR_RULES: [ErrorKind, RegExp][] = [
  // First: the address in the line can hold any of the words below.
  ["unsupported", /^\[gallery-dl\]\[error\] Unsupported URL |\bNo photos or videos found on this page\b/],
  ["diskFull", /no space left|disk full|enospc|not enough (disk )?space/i],
  ["notFound", /\bnot ?found|could not be found|does not exist|no longer exists|suspended|deactivated/i],
  ["rateLimit", /(?<![/\w])429\b(?!\.\w)|rate ?limits?|too many requests/i],
  // Instagram sends a sign-in it no longer takes to its login page, to a check of the account, or to its front page.
  ["auth", /\bHTTP redirect to (?:login|challenge|home) page\b/],
  // Word-anchored on purpose: "author", "authority", "authored by" and "plugin" are not auth failures.
  [
    "auth",
    /\bauth(?:(?:entication|enticate[ds]?|enticator|orization|orized|orised)(?:error)?|error|required)?\b|\blog ?in(?:error|required)?\b|(?<!\bno )\bcookies needed\b/i,
  ],
  ["auth", /(?<![/\w])40[13]\b(?!\.\w)/i],
  ["auth", /\bunauthori[sz]ed\b|\bunauthenticated\b/i],
];

/** The page reader got little from the site, and a browser may get more: past a check, or from a page its scripts fill. */
export function needsBrowser(line: string): boolean {
  return /^\[page\]\[(?:info|error)\] (?:A browser may see more|A browser has to|No photos or videos found|ChallengeError|HttpError: '403)/.test(line);
}

/**
 * One try at a file that didn't work. gallery-dl has another address for most files and goes on to that, as it does with
 * every Instagram story that is a video; a file no address worked for gets a line of its own, "Failed to download …".
 */
export const isFailedTry = (line: string): boolean => /^\[downloader\.[^\]]+\]\[error\]/.test(line);

export function classifyError(line: string): ErrorKind | null {
  if (isTakenLine(line)) return "otherAccount";
  return ERROR_RULES.find(([, pattern]) => pattern.test(line))?.[0] ?? null;
}
