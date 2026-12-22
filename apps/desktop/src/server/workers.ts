import { freemem } from "node:os";
import type { ProcessHandle, ProcessResult } from "@/server/runner";

/** Workers start this far apart, so they do not all open the archive and fetch the first page at once. */
export const WORKER_STAGGER_MS = 1000;
/** After the first few the others are only more of the same, and 128 of them a second apart took two minutes. */
const FIRST_FEW = 4;
const LATER_STAGGER_MS = 400;
/** Each is a process that unpacks itself. Past the first few, the next one waits while the PC has less memory free than this. */
const SPARE_MEMORY = 1024 ** 3;

const hasRoom = () => freemem() > SPARE_MEMORY;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One result for the step: a spawn error wins, then the first failing exit code, else success. */
export function combineResults(results: ProcessResult[]): ProcessResult {
  const spawnError = results.find((result) => result.spawnError)?.spawnError;
  if (spawnError) return { exitCode: null, spawnError };
  const failed = results.find((result) => result.exitCode !== 0);
  return { exitCode: failed ? failed.exitCode : 0 };
}

/**
 * Starts the parallel workers of one step as a single handle: `done` settles when every worker has ended,
 * and `stop` stops the ones already started and keeps the rest from starting. A failing worker does not stop
 * the others; the files they save are good, and the step still reports the failure.
 *
 * Each worker has its own share of the files, so one is never left out: while memory is short it starts later, at the
 * latest when the ones before it have ended.
 */
export function startWorkers(
  starters: Array<() => ProcessHandle>,
  staggerMs: number = WORKER_STAGGER_MS,
  wait: (ms: number) => Promise<void> = delay,
  roomForMore: () => boolean = hasRoom,
): ProcessHandle {
  const handles: ProcessHandle[] = [];
  let stopped = false;
  let running = 0;

  const done = (async () => {
    const results: Promise<ProcessResult>[] = [];
    for (let index = 0; index < starters.length; index++) {
      const few = index < FIRST_FEW;
      if (index > 0) await wait(few ? staggerMs : Math.min(staggerMs, LATER_STAGGER_MS));
      while (!few && !stopped && running > 0 && !roomForMore()) await wait(WORKER_STAGGER_MS);
      if (stopped) break;
      const handle = starters[index]!();
      handles.push(handle);
      running += 1;
      results.push(handle.done.finally(() => (running -= 1)));
    }
    return combineResults(await Promise.all(results));
  })();

  return {
    pid: undefined,
    done,
    async stop() {
      stopped = true;
      await Promise.all(handles.map((handle) => handle.stop()));
    },
  };
}
