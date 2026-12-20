import "server-only";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readdir, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import type { RunEvent } from "@grabberx/shared/lib/spec";
import { parseLine } from "@grabberx/shared/lib/parse-line";

export interface StartProcessOptions {
  exe: string;
  argv: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  onEvent: (event: RunEvent) => void;
  onRaw: (stream: "stdout" | "stderr", line: string) => void;
}

export interface ProcessResult {
  exitCode: number | null;
  /** Set when the process could not be started at all, e.g. "ENOENT" for a missing exe. */
  spawnError?: string;
}

export interface ProcessHandle {
  pid: number | undefined;
  done: Promise<ProcessResult>;
  stop(): Promise<void>;
}

export type StartProcess = (options: StartProcessOptions) => ProcessHandle;

export function killTreeWindows(pid: number): Promise<void> {
  return new Promise((resolve) => {
    // taskkill /T also kills the second process a PyInstaller one-file exe (or a Chocolatey shim) starts;
    // child.kill() would only kill the bootloader and leave the real program holding the archive lock.
    const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { shell: false, windowsHide: true, stdio: "ignore" });
    killer.on("error", () => resolve());
    killer.on("close", () => resolve());
  });
}

function killTree(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid !== undefined) void killTreeWindows(child.pid);
  else child.kill("SIGKILL");
}

export interface CollectResult {
  code: number | null;
  timedOut: boolean;
  spawnError?: string;
}

/**
 * Runs a short-lived program once, handing its output to the callbacks; `onOut` returns false to give up on it. After
 * `timeoutMs` its whole process tree is killed, and the answer does not wait for it.
 */
export function collect(
  exe: string,
  args: string[],
  { timeoutMs, input, onOut, onErr }: { timeoutMs: number; input?: string; onOut?: (chunk: Buffer) => boolean | void; onErr?: (chunk: Buffer) => void },
): Promise<CollectResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      // The program is a user setting or a found binary, not a project file, so it must not be traced into the build.
      child = spawn(/*turbopackIgnore: true*/ exe, args, { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      resolve({ code: null, timedOut: false, spawnError: error instanceof Error ? error.message : String(error) });
      return;
    }
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const finish = (code: number | null, spawnError?: string) => {
      clearTimeout(timer);
      resolve({ code, timedOut, ...(spawnError ? { spawnError } : {}) });
    };
    let abandoned = false;
    const abandon = () => {
      // Output can keep arriving while the kill is under way.
      if (abandoned) return;
      abandoned = true;
      killTree(child);
      finish(null);
    };
    timer = setTimeout(() => {
      timedOut = true;
      abandon();
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      if (onOut?.(chunk) === false) abandon();
    });
    child.stderr?.on("data", (chunk: Buffer) => onErr?.(chunk));
    child.on("error", (error: NodeJS.ErrnoException) => finish(null, error.code ?? error.message));
    child.on("close", (code) => finish(code));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

const KILL_ATTEMPTS = 5;
const KILL_WAIT_MS = 5000;

export const startProcess: StartProcess = (options) => {
  let finished = false;
  let resolveDone: (result: ProcessResult) => void = () => {};
  const done = new Promise<ProcessResult>((resolve) => {
    resolveDone = resolve;
  });
  const finish = (result: ProcessResult): void => {
    if (finished) return;
    finished = true;
    resolveDone(result);
  };

  let child: ChildProcess;
  try {
    child = spawn(options.exe, options.argv, {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", ...options.env },
    });
  } catch (error) {
    finish({ exitCode: null, spawnError: error instanceof Error ? error.message : String(error) });
    return { pid: undefined, done, stop: async () => {} };
  }

  child.on("error", (error: NodeJS.ErrnoException) => finish({ exitCode: null, spawnError: error.code ?? error.message }));
  child.on("close", (code) => finish({ exitCode: code }));

  for (const stream of ["stdout", "stderr"] as const) {
    const source = child[stream];
    if (!source) continue;
    createInterface({ input: source, crlfDelay: Infinity }).on("line", (line) => {
      options.onRaw(stream, line);
      const event = parseLine(stream, line);
      if (event) options.onEvent(event);
    });
  }

  const stop = async (): Promise<void> => {
    const pid = child.pid;
    if (!finished && pid !== undefined) {
      // A stopped run frees its account, so a program that is still alive is killed again before it is given up on.
      for (let attempt = 0; attempt < KILL_ATTEMPTS && !finished; attempt += 1) {
        if (process.platform === "win32") {
          await killTreeWindows(pid);
        } else {
          // detached: true made the child a group leader, so the negative pid kills its children too.
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
        await Promise.race([done, new Promise((resolve) => setTimeout(resolve, KILL_WAIT_MS).unref?.())]);
        // It ended, but something still holds its output open, so "close" may never come.
        if (child.exitCode !== null || child.signalCode !== null) break;
      }
      if (!finished && child.exitCode === null && child.signalCode === null) console.warn(`grabberX: process ${pid} could not be stopped.`);
    }
    // If the kill never reports back, resolve anyway so the queue cannot hang on a lost process.
    finish({ exitCode: null });
  };

  return { pid: child.pid, done, stop };
};

/**
 * gallery-dl's own unfinished files: `x.jpg.part`, and the fragments its video downloader writes,
 * `x.mp4.part-Frag3` and `x.mp4.part-Frag3.part`. Only these exact shapes: a finished file whose title
 * holds ".part-" (a Reddit post called "Set.part-2", say) must never match, or the sweep deletes it.
 */
export const PART_FILE = /\.part(-Frag\d+(\.part)?)?$/i;

/** Deletes gallery-dl's leftover `*.part` / `*.part-Frag*` files recursively. Returns the count. */
export async function sweepPartFiles(dir: string): Promise<number> {
  if (!isAbsolute(dir)) return 0;
  let removed = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) removed += await sweepPartFiles(full);
    else if (entry.isFile() && PART_FILE.test(entry.name)) {
      // A failure means it is already gone.
      removed += await unlink(full).then(() => 1, () => 0);
    }
  }
  return removed;
}
