import "server-only";
import { probeArgv } from "@grabberx/shared/lib/command";
import { parseProbeTotal, totalEligible } from "@grabberx/shared/lib/progress";
import type { JobSpec, Settings } from "@grabberx/shared/lib/spec";
import { siteKey } from "@grabberx/shared/lib/request-site";
import { askGalleryDl } from "@/server/gallery-dl-output";
import { FIRST_PAGE, requestBudget } from "@/server/request-budget";
import { getCachedTotal, saveCachedTotal } from "@/server/store";

/**
 * How long a looked-up count is reused. The lookup is one more API request per run, which scheduled "update all"
 * runs would otherwise repeat for every account. An account grows slowly, and a run that outgrows the cached
 * count asks again (`refresh`).
 */
export const TOTAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface ProbeOptions {
  /** Skip the cache: the run has already passed the cached count, so the account grew. */
  refresh?: boolean;
}

export type ProbeTotal = (
  spec: JobSpec,
  settings: Settings,
  signal: AbortSignal,
  options?: ProbeOptions,
) => Promise<number | undefined>;

export function totalCacheKey(spec: Pick<JobSpec, "site" | "account">): string {
  return `${spec.site}:${spec.account.toLowerCase()}`;
}

/** The account's post count: from the cache while it is fresh, otherwise looked up and cached. */
export const probeTotal: ProbeTotal = async (spec, settings, signal, options = {}) => {
  if (!totalEligible(spec) || signal.aborted) return undefined;
  const key = totalCacheKey(spec);
  if (!options.refresh) {
    const cached = await getCachedTotal(key).catch(() => undefined);
    if (cached && Date.now() - Date.parse(cached.at) < TOTAL_MAX_AGE_MS) return cached.total;
  }
  // Only a progress bar depends on it, so it never adds to a limit that is near.
  if ((await requestBudget.heldUntil(siteKey(spec))) !== null) return undefined;
  await requestBudget.spend(siteKey(spec), FIRST_PAGE);
  // Any failure just means no progress bar; the run does not depend on it.
  const output = await askGalleryDl(probeArgv(spec, settings), settings, signal);
  const total = output === undefined ? undefined : parseProbeTotal(output);
  if (total !== undefined) {
    await saveCachedTotal(key, total).catch((error: unknown) => {
      console.warn("grabberX: could not cache the account's post count.", error);
    });
  }
  return total;
};
