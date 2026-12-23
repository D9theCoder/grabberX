import "server-only";
import { join } from "node:path";
import { DEFAULT_COOLDOWN_S, freeAt, limitedBy, newBucket, rolled, spent, START_BUDGET } from "@/lib/request-budget";
import type { Bucket } from "@/lib/request-budget";
import { countsRequests } from "@grabberx/shared/lib/request-site";
import { SITES } from "@grabberx/shared/lib/sites";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeAtomic } from "@/server/store";

/**
 * The requests every part of the app makes to a site, counted together: downloads, checks and the post count lookup
 * use the same sign-in, so they use up the same limit. Kept in `rate-limits.json`, so a restart doesn't walk into a
 * limit that is still running.
 */

/** A process that looks up the account and reads the first page of its posts. */
export const FIRST_PAGE = 2;
/** Posts on one page of X's media tab, roughly. */
export const POSTS_PER_PAGE = 20;
/** What one check or update of an account that has little new costs, roughly. */
export const PER_CHECK = FIRST_PAGE + 1;
const SAVE_AFTER_MS = 1000;
/**
 * Most sites counted at once. "Other URL" runs and phones count by host name, so without a cap a paired phone could make
 * rate-limits.json grow without end, each new name rewriting the whole file. A named site always gets its count.
 */
export const MAX_BUCKETS = 100;
const NAMED_SITES = new Set<string>(SITES.map((site) => site.id));

const isBucket = (value: unknown): value is Bucket => {
  if (typeof value !== "object" || value === null) return false;
  const { budget, windowStart, used, limited, cooldownUntil } = value as Record<string, unknown>;
  return [budget, windowStart, used, cooldownUntil].every((n) => typeof n === "number" && Number.isFinite(n)) && typeof limited === "boolean";
};

export class RequestBudget {
  private buckets: Promise<Map<string, Bucket>> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private readonly write = serial();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly jitterMs: () => number = () => 5_000 + Math.random() * 15_000,
  ) {}

  private file = () => join(gatherHome(), "rate-limits.json");

  private load(): Promise<Map<string, Bucket>> {
    this.buckets ??= readJson(this.file()).then((json) => {
      const entries = typeof json === "object" && json !== null ? Object.entries(json) : [];
      return new Map(entries.filter((entry): entry is [string, Bucket] => isBucket(entry[1])));
    });
    return this.buckets;
  }

  private async change(key: string, next: (bucket: Bucket, now: number) => Bucket): Promise<void> {
    const buckets = await this.load();
    const now = this.now();
    if (!buckets.has(key) && buckets.size >= MAX_BUCKETS && !NAMED_SITES.has(key)) {
      // Room is made by dropping the host least recently counted, and never a named site.
      const oldest = [...buckets].filter(([name]) => !NAMED_SITES.has(name)).sort((a, b) => a[1].windowStart - b[1].windowStart)[0];
      if (!oldest) return;
      buckets.delete(oldest[0]);
    }
    buckets.set(key, next(buckets.get(key) ?? newBucket(now), now));
    this.timer ??= setTimeout(() => void this.flush(), SAVE_AFTER_MS);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const buckets = await this.load();
    await this.write(() => writeAtomic(this.file(), JSON.stringify(Object.fromEntries(buckets)))).catch((error: unknown) => {
      console.warn("grabberX: could not save the request counts.", error);
    });
  }

  spend(key: string, requests: number): Promise<void> {
    return countsRequests(key) ? this.change(key, (bucket, now) => spent(bucket, requests, now)) : Promise.resolve();
  }

  /** The site limited requests. The wait is a little longer than it asked, so everything held does not resume on the second. */
  limited(key: string, seconds = DEFAULT_COOLDOWN_S): Promise<void> {
    return this.change(key, (bucket, now) => limitedBy(bucket, seconds + this.jitterMs() / 1000, now));
  }

  /** Requests the site takes in one window, as far as this has learned; null where requests aren't counted. */
  async perWindow(key: string): Promise<number | null> {
    if (!countsRequests(key)) return null;
    return (await this.load()).get(key)?.budget ?? START_BUDGET;
  }

  /** When the site may be asked again, or null when it may be asked now. */
  async heldUntil(key: string): Promise<number | null> {
    const buckets = await this.load();
    const now = this.now();
    const saved = buckets.get(key);
    // A wait noted while the clock was ahead is cut to a day, and that day has to start only once.
    if (saved && rolled(saved, now) !== saved) await this.change(key, rolled);
    const bucket = buckets.get(key);
    const at = bucket ? freeAt(bucket, countsRequests(key), now) : 0;
    return at > now ? at : null;
  }
}

export const requestBudget = globalSingleton("request-budget", () => new RequestBudget());
