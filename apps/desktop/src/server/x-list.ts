import "server-only";
import type { Settings } from "@grabberx/shared/lib/spec";
import { classifyError } from "@grabberx/shared/lib/parse-line";
import { LIST_LINE, parseListLine } from "@/lib/x-list";
import type { ListFile, ListSweep } from "@/lib/x-list";
import { SNOWFLAKES } from "@grabberx/shared/lib/post-info";
import { changeCheckHistory, readCheckHistory } from "@/server/check-history";
import { POSTS_PER_PAGE } from "@/server/request-budget";
import type { RequestBudget } from "@/server/request-budget";
import type { StartProcess } from "@/server/runner";

/** X limits a List's timeline apart from the accounts' own. */
export const LIST_KEY = "x:list";
const MEMBERS_FRESH_MS = 24 * 60 * 60_000;
/** Reading further back costs more than asking the accounts that are left. */
const MAX_FILES = 600;
const TIMEOUT_MS = 2 * 60_000;
/**
 * A thread is listed with its older posts first, so one old post does not mean the rest are old. The middle one of
 * the last few does.
 */
const EDGE = 15;

const timeOf = (id: bigint) => Number((id >> SNOWFLAKES.x.shift) + SNOWFLAKES.x.epoch);

function edgeOf(files: readonly ListFile[]): number {
  const last = files.slice(-EDGE).map((file) => timeOf(file.id)).sort((a, b) => a - b);
  return last[Math.floor(last.length / 2)] ?? Number.POSITIVE_INFINITY;
}

export interface ListDeps {
  startProcess: StartProcess;
  budget: Pick<RequestBudget, "spend" | "limited" | "heldUntil">;
  now: () => number;
}

/** Runs one listing. Resolves with whether it answered in full, or was stopped because `onLine` had enough. */
async function ask(deps: ListDeps, settings: Settings, args: string[], signal: AbortSignal | undefined, onLine: (line: string) => boolean): Promise<boolean> {
  const { browser, profile } = settings.cookies;
  const cookies = browser === "none" ? [] : ["--cookies-from-browser", profile ? `${browser}:${profile}` : browser];
  let enough = false;
  let failed = false;
  let limitedFor: number | undefined;
  const handle = deps.startProcess({
    exe: settings.galleryDlPath,
    argv: ["--no-colors", ...cookies, ...args],
    cwd: settings.mediaRoot,
    onRaw: (stream, line) => {
      if (stream !== "stdout" || enough || !onLine(line)) return;
      enough = true;
      void handle.stop();
    },
    onEvent: (event) => {
      if (event.t === "wait") {
        limitedFor = event.seconds;
        failed = true;
        void handle.stop();
      } else if (event.t === "log" && event.level === "error") {
        failed = true;
        if (classifyError(event.line) === "rateLimit") limitedFor ??= 15 * 60;
      }
    },
  });
  const stop = () => {
    failed = true;
    void handle.stop();
  };
  const timer = setTimeout(stop, TIMEOUT_MS);
  timer.unref?.();
  signal?.addEventListener("abort", stop, { once: true });
  const { exitCode } = await handle.done;
  clearTimeout(timer);
  signal?.removeEventListener("abort", stop);
  if (limitedFor !== undefined) await deps.budget.limited(LIST_KEY, limitedFor);
  return enough || (!failed && exitCode === 0);
}

/** Who is on the List, asked once a day. */
async function membersOf(deps: ListDeps, settings: Settings, list: string, signal?: AbortSignal): Promise<ReadonlySet<string> | null> {
  const { members } = await readCheckHistory();
  if (members?.list === list && deps.now() - members.at < MEMBERS_FRESH_MS) return new Set(members.names);
  const names: string[] = [];
  await deps.budget.spend(LIST_KEY, 1);
  const url = `https://x.com/i/lists/${list}/members`;
  const ok = await ask(deps, settings, ["-g", "-o", "extractor.twitter.users=https://x.com/{core[screen_name]}", url], signal, (line) => {
    const name = /^https:\/\/x\.com\/([A-Za-z0-9_]{1,15})$/.exec(line.trim())?.[1];
    if (name) names.push(name.toLowerCase());
    return false;
  });
  if (!ok || names.length === 0) return null;
  await changeCheckHistory((history) => {
    history.members = { list, at: deps.now(), names };
  });
  return new Set(names);
}

/**
 * Reads the List back to `since`, or as far as is worth it. Null when there is no List, or it can't be read now: the
 * accounts are then asked one by one, as without one.
 */
export async function sweepList(deps: ListDeps, settings: Settings, since: number, signal?: AbortSignal): Promise<ListSweep | null> {
  const list = settings.xList;
  if (!list || (await deps.budget.heldUntil(LIST_KEY)) !== null) return null;
  const members = await membersOf(deps, settings, list, signal);
  if (!members || signal?.aborted) return null;
  const files: ListFile[] = [];
  const ok = await ask(deps, settings, ["--print", LIST_LINE, `https://x.com/i/lists/${list}`], signal, (line) => {
    const file = parseListLine(line);
    if (file) files.push(file);
    return files.length >= MAX_FILES || (files.length >= EDGE && edgeOf(files) < since);
  });
  await deps.budget.spend(LIST_KEY, 1 + Math.floor(files.length / POSTS_PER_PAGE));
  // What was read before it failed is still true; only how far back it reached is less.
  return ok || files.length > 0 ? { files, members, coveredSince: edgeOf(files) } : null;
}
