/**
 * The videos waiting for this phone to keep its own smoothing of them as smooth copies (Settings → Motion), as written
 * down between runs of the app, and what each answer from the phone's side means for them.
 */
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";

/** What is needed to find a video again: where it is, and its size for the copy kept of it whole. */
export type PhoneJobFile = Pick<OfflineIndexFile, "id" | "account" | "folder" | "filename" | "v" | "size">;

/** One video waiting. `id` is the name its copy gets (`phoneCopyId`); `tries` counts the times it failed. */
export interface PhoneJob {
  id: string;
  file: PhoneJobFile;
  addedAt: number;
  tries: number;
}

/** The videos waiting, the oldest first, and those given up on, by name, with the settings they were tried at. */
export interface PhoneQueue {
  jobs: PhoneJob[];
  givenUp: Record<string, string>;
}

/** The most videos kept waiting; the oldest go past it. */
export const MOST_WAITING = 100;
/** The most given up on that are remembered. */
export const MOST_GIVEN_UP = 500;
/** Failures before a video is given up on, at the same settings. */
export const MOST_TRIES = 2;

export const EMPTY_QUEUE: PhoneQueue = { jobs: [], givenUp: {} };

const isText = (value: unknown): value is string => typeof value === "string";

function parseFile(value: unknown): PhoneJobFile | null {
  if (!value || typeof value !== "object") return null;
  const file = value as Partial<PhoneJobFile>;
  if (!isText(file.id) || !isText(file.account) || !isText(file.folder) || !isText(file.filename) || !isText(file.v)) return null;
  return { id: file.id, account: file.account, folder: file.folder, filename: file.filename, v: file.v, size: typeof file.size === "number" ? file.size : 0 };
}

/** What was written down, without anything that can't be read. */
export function parseQueue(text: string | null): PhoneQueue {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "null");
  } catch {
    return EMPTY_QUEUE;
  }
  if (!value || typeof value !== "object") return EMPTY_QUEUE;
  const saved = value as { jobs?: unknown; givenUp?: unknown };
  const jobs = Array.isArray(saved.jobs)
    ? saved.jobs.flatMap((entry: Partial<PhoneJob> | null) => {
        const file = parseFile(entry?.file);
        return entry && isText(entry.id) && file ? [{ id: entry.id, file, addedAt: typeof entry.addedAt === "number" ? entry.addedAt : 0, tries: typeof entry.tries === "number" ? entry.tries : 0 }] : [];
      })
    : [];
  const givenUp: Record<string, string> = {};
  if (saved.givenUp && typeof saved.givenUp === "object") {
    for (const [id, at] of Object.entries(saved.givenUp as Record<string, unknown>)) if (isText(at)) givenUp[id] = at;
  }
  return { jobs: jobs.slice(-MOST_WAITING), givenUp };
}

/** `queue` with `job` waiting last, unless it waits already; the oldest go past `MOST_WAITING`. */
export function withJob(queue: PhoneQueue, job: PhoneJob): PhoneQueue {
  if (queue.jobs.some(({ id }) => id === job.id)) return queue;
  return { ...queue, jobs: [...queue.jobs, job].slice(-MOST_WAITING) };
}

export const withoutJob = (queue: PhoneQueue, id: string): PhoneQueue => ({ ...queue, jobs: queue.jobs.filter((job) => job.id !== id) });

/** `queue` without `id`, which is remembered as given up on at `settings`, so it isn't tried again at them. */
export function givenUp(queue: PhoneQueue, id: string, settings: string): PhoneQueue {
  const kept = Object.entries({ ...queue.givenUp, [id]: settings }).slice(-MOST_GIVEN_UP);
  return { jobs: queue.jobs.filter((job) => job.id !== id), givenUp: Object.fromEntries(kept) };
}

/** Whether `id` was given up on at the settings now: other settings may well work. */
export const gaveUpOn = (queue: PhoneQueue, id: string, settings: string): boolean => queue.givenUp[id] === settings;

/** `queue` after `id` failed once more: given up on after `MOST_TRIES`. */
export function failed(queue: PhoneQueue, id: string, settings: string): PhoneQueue {
  const job = queue.jobs.find((entry) => entry.id === id);
  if (!job) return queue;
  if (job.tries + 1 >= MOST_TRIES) return givenUp(queue, id, settings);
  return { ...queue, jobs: queue.jobs.map((entry) => (entry.id === id ? { ...entry, tries: entry.tries + 1 } : entry)) };
}

/** The phone's answer for one video. */
export type PhoneOutcome = "kept" | "busy" | "charger" | "wifi" | "hot" | "stopped" | "tooBig" | "notNeeded" | "unsupported" | "pinned";

/**
 * What an answer means: `done` (kept, or cached on purpose already) leaves the queue; `giveUp` leaves it and isn't tried
 * again at these settings; `wait` stays, and nothing more is tried until later.
 */
export function afterOutcome(outcome: PhoneOutcome): "done" | "giveUp" | "wait" {
  switch (outcome) {
    case "kept":
    case "pinned":
      return "done";
    case "tooBig":
    case "notNeeded":
    case "unsupported":
      return "giveUp";
    default:
      return "wait";
  }
}

/** What a line under the setting says while videos wait, or null when none do. */
export function waitingLine(waiting: number, making: number | null, blocked: PhoneOutcome | null): string | null {
  if (making !== null) {
    const more = waiting > 1 ? `, then ${waiting - 1} more` : "";
    return `Saving a video now, ${Math.floor(making * 100)}%${more}.`;
  }
  if (waiting === 0) return null;
  const videos = waiting === 1 ? "1 video waits" : `${waiting} videos wait`;
  switch (blocked) {
    case "charger":
      return `${videos} until this phone is plugged in.`;
    case "busy":
      return `${videos} while a smoothed video plays.`;
    case "wifi":
      return `${videos} for Wi-Fi, as Download over says.`;
    case "hot":
      return `${videos} until this phone cools down.`;
    default:
      return `${videos} to be saved.`;
  }
}
