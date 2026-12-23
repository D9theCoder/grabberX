/**
 * Clearing this phone's own runs from History. A run the PC has in full is forgotten. One it doesn't have yet still says
 * which files go with it, so its record stays, out of sight, until the PC has them.
 */
import type { PhoneJob } from "../../modules/phone-downloads";

const OVER = new Set(["done", "failed", "stopped"]);

/** The app is told of no more of its runs than this, so older ones may turn up once these are gone. */
export const JOBS_LISTED = 100;

export function parseCleared(text: string | null): string[] {
  try {
    const saved: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The runs that are over and still shown. */
export const clearableRuns = (jobs: readonly PhoneJob[], cleared: readonly string[]): PhoneJob[] => jobs.filter((job) => OVER.has(job.status) && !cleared.includes(job.id));

/** What a cleared run comes to: forgotten once the PC has it all, and out of the list once it is gone. */
export function settleCleared(jobs: readonly PhoneJob[], cleared: readonly string[]): { forget: string[]; cleared: string[] } {
  const here = new Map(jobs.map((job) => [job.id, job]));
  const all = jobs.length < JOBS_LISTED;
  return {
    forget: cleared.filter((id) => here.get(id)?.synced),
    cleared: cleared.filter((id) => here.has(id) || !all),
  };
}
