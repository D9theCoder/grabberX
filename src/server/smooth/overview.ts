import "server-only";
import { GB } from "@grabberx/shared/lib/smooth-cache";
import type { SmoothItem, SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
import { getCacheSettings, listCopies } from "@/server/smooth/cache";
import { jobItems } from "@/server/smooth/jobs";

/** The smoothed videos the Settings page lists: the ones being made, and the saved ones. */
export async function smoothLibrary(): Promise<SmoothLibrary> {
  const [settings, copies] = await Promise.all([getCacheSettings(), listCopies()]);
  const jobs = jobItems();
  const working = new Set(jobs.map((job) => job.id));
  const saved: SmoothItem[] = copies
    .filter((copy) => !working.has(copy.key))
    .map((copy) => ({
      id: copy.key,
      account: copy.account,
      path: copy.path,
      version: copy.version,
      madeWith: copy.madeWith,
      state: "saved",
      progress: 1,
      left: null,
      note: null,
      bytes: copy.bytes,
      addedAt: copy.createdAt,
    }));
  return {
    // By when each was asked for, so a row stays where it is as it goes from waiting to saved.
    items: [...jobs, ...saved].sort((a, b) => b.addedAt - a.addedAt),
    usedBytes: copies.reduce((sum, copy) => sum + copy.bytes, 0),
    limitBytes: settings.limitGB * GB,
  };
}
