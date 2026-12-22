import "server-only";
import { execFile, spawn } from "node:child_process";
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import type { JobSpec } from "@grabberx/shared/lib/spec";
import { findFirefox } from "@/server/page-reader";

type Browser = JobSpec["advanced"]["cookies"]["browser"];

const PROGRAMS = { firefox: "firefox.exe", chrome: "chrome.exe", edge: "msedge.exe" } as const;
const PERSON_MS = 3 * 60_000;
const LOOK_MS = 2000;
const FILES = ["cookies.sqlite", "cookies.sqlite-wal"];

async function programOf(browser: Exclude<Browser, "none">): Promise<string | null> {
  for (const root of ["HKCU", "HKLM"]) {
    const key = `${root}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${PROGRAMS[browser]}`;
    const answer = await new Promise<string>((resolve) => {
      execFile("reg.exe", ["query", key, "/ve"], { windowsHide: true }, (error, out) => resolve(error ? "" : out));
    });
    const path = /REG_SZ\s+"?([^"\r\n]+\.exe)/i.exec(answer)?.[1];
    if (path) return path;
  }
  return null;
}

/** Opens an address in the user's browser. False when it isn't installed. */
async function open(browser: Exclude<Browser, "none">, url: string): Promise<boolean> {
  const program = await programOf(browser);
  if (!program || !/^https?:\/\//i.test(url)) return false;
  // The server's own settings, its key among them, are not the browser's business.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GATHER|ELECTRON|NODE)_/i.test(name))) as NodeJS.ProcessEnv;
  return new Promise((resolve) => {
    const child = spawn(/*turbopackIgnore: true*/ program, [url], { detached: true, shell: false, stdio: "ignore", env });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

const changedAt = (profile: string) =>
  Promise.all(FILES.map((name) => stat(/*turbopackIgnore: true*/ join(profile, name)).then((info) => `${info.size} ${info.mtimeMs}`, () => ""))).then(String);

/** The marks of a passed check that Firefox has for a host, as text to compare. Its newest cookies are in the second file. */
export async function passedChecks(profile: string, host: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "grabberx-look-"));
  try {
    for (const name of FILES) await copyFile(/*turbopackIgnore: true*/ join(profile, name), join(folder, name)).catch(() => {});
    const database = new DatabaseSync(join(folder, FILES[0]!));
    try {
      const rows = database.prepare("SELECT host, name, value FROM moz_cookies WHERE name = 'cf_clearance' OR name LIKE '\\_\\_ddg%' ESCAPE '\\'").all();
      return rows
        .filter((row) => host === String(row.host).replace(/^\./, "") || (String(row.host).startsWith(".") && host.endsWith(String(row.host))))
        .map((row) => `${row.host} ${row.name} ${row.value}`)
        .sort()
        .join("\n");
    } finally {
      database.close();
    }
  } catch {
    return "";
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** Resolves true once Firefox has a new mark of a passed check for the host, false when time is up or `signal` aborts. */
export async function waitForCheck(profile: string, host: string, before: string, signal: AbortSignal, ms = PERSON_MS, lookMs = LOOK_MS): Promise<boolean> {
  let seen = "";
  for (const until = Date.now() + ms; Date.now() < until && !signal.aborted; ) {
    await sleep(lookMs, undefined, { signal }).catch(() => {});
    const now = await changedAt(profile);
    if (now === seen || signal.aborted) continue;
    seen = now;
    const marks = await passedChecks(profile, host);
    if (marks && marks !== before) return true;
  }
  return false;
}

/**
 * Opens a page in the browser whose cookies the run takes, for a check only a person can pass (ADR-43), and waits for it.
 * "opened": it is there, but whether the check was passed can't be seen, as only Firefox's cookies can be read.
 */
export type AskPerson = (url: string, cookies: JobSpec["advanced"]["cookies"], signal: AbortSignal) => Promise<"passed" | "waited" | "opened" | "none">;

export const askPerson: AskPerson = async (url, { browser, profile }, signal) => {
  if (browser === "none") return "none";
  const firefox = browser === "firefox" && !profile?.trim() ? await findFirefox() : undefined;
  const host = new URL(url).hostname;
  const before = firefox ? await passedChecks(firefox.profile, host) : "";
  if (signal.aborted || !(await open(browser, url))) return "none";
  if (!firefox) return "opened";
  return (await waitForCheck(firefox.profile, host, before, signal)) ? "passed" : "waited";
};
