import "server-only";
import { randomUUID } from "node:crypto";
import { DEFAULT_PLAN_TIER, estimateOfflineBytes } from "@grabberx/shared/lib/offline";
import type {
  OfflineIndexFile,
  OfflineOrder,
  OfflinePlanEntry,
  OfflinePlanTotals,
  OfflineQuality,
} from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";

const MAX_SKIPPED_RUN = 200;

export type CopyOutcome = { state: "ready"; bytes: number } | { state: "failed" } | { state: "pending" };

/** What the plan needs to know about a listed file, worked out once per listing and settings. */
export interface PlanFile {
  file: OfflineIndexFile;
  quality: OfflineQuality;
  /** Set when the account's quality differs from the plan's for its kind, so the phone knows which copy it is. */
  preset?: string;
  tier: number;
  /** The account's own limit, shared by its files; null for none. */
  accountBudget: number | null;
  /** Why the file gets no copy; null when it may have one. */
  refusal: "account" | "size" | "length" | "favorites" | null;
}

export interface SkippedCounts {
  size: number;
  length: number;
  favorites: number;
  account: number;
  budget: number;
}

export interface PlanInput {
  /** In the order the room goes (`comparePlanFiles`). */
  files: readonly PlanFile[];
  budgetBytes: number;
  copyOf: (file: PlanFile) => CopyOutcome;
}

/** Newest first: the post id in a file name grows with time. The phone sorts with the same rule. */
export function comparePlanOrder(a: Pick<OfflineIndexFile, "filename" | "id">, b: Pick<OfflineIndexFile, "filename" | "id">): number {
  const byName = compareNames(b.filename, a.filename);
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Lower tiers first; within a tier, as `order` says. Sizes are the estimates, which don't change as copies are made. */
export function comparePlanFiles(order: OfflineOrder): (a: PlanFile, b: PlanFile) => number {
  return (a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (order === "oldest") return comparePlanOrder(b.file, a.file);
    if (order === "smallest") {
      const bySize = estimateOfflineBytes(a.file, a.quality) - estimateOfflineBytes(b.file, b.quality);
      if (bySize !== 0) return bySize;
    }
    return comparePlanOrder(a.file, b.file);
  };
}

export function pathInAccount(file: Pick<OfflineIndexFile, "folder" | "filename">): string {
  return file.folder ? `${file.folder}/${file.filename}` : file.filename;
}

/**
 * The files a phone should keep a copy of, in the order of `files`, until the budget is used up. A copy that is ready
 * counts its real size, one that is not counts the estimate. A file that cannot be converted is listed but takes no
 * room. An account with a limit of its own stops at it, and leaves the rest of the room to the others.
 */
export function buildOfflinePlan({ files, budgetBytes, copyOf }: PlanInput): { entries: OfflinePlanEntry[]; skipped: SkippedCounts } {
  const entries: OfflinePlanEntry[] = [];
  const skipped: SkippedCounts = { size: 0, length: 0, favorites: 0, account: 0, budget: 0 };
  const accountUsed = new Map<string, number>();
  let used = 0;
  let missed = 0;
  let full = false;
  for (const planned of files) {
    const { file } = planned;
    if (planned.refusal) {
      skipped[planned.refusal] += 1;
      continue;
    }
    if (full) {
      skipped.budget += 1;
      continue;
    }
    const outcome = copyOf(planned);
    const base: OfflinePlanEntry = {
      id: file.id,
      account: file.account,
      path: pathInAccount(file),
      v: file.v,
      kind: file.kind,
      bytes: 0,
      state: "failed",
      ...(planned.preset ? { preset: planned.preset } : {}),
      ...(planned.tier !== DEFAULT_PLAN_TIER ? { tier: planned.tier } : {}),
    };
    if (outcome.state === "failed") {
      entries.push(base);
      continue;
    }
    const bytes = outcome.state === "ready" ? outcome.bytes : estimateOfflineBytes(file, planned.quality);
    const accountKey = file.account.toLowerCase();
    const accountBytes = accountUsed.get(accountKey) ?? 0;
    // A file too big for what is left is skipped, so one huge video at the top cannot empty the whole plan.
    if (used + bytes > budgetBytes || (planned.accountBudget !== null && accountBytes + bytes > planned.accountBudget)) {
      skipped.budget += 1;
      // Past the budget nearly everything is skipped, so stop looking once a long run of files has not fit. An account
      // at its own limit says nothing about the rest, which may still fit.
      if (used + bytes > budgetBytes && (missed += 1) >= MAX_SKIPPED_RUN) full = true;
      continue;
    }
    missed = 0;
    used += bytes;
    accountUsed.set(accountKey, accountBytes + bytes);
    entries.push({ ...base, bytes, state: outcome.state });
  }
  return { entries, skipped };
}

export function planTotals(entries: readonly OfflinePlanEntry[]): OfflinePlanTotals {
  const totals: OfflinePlanTotals = { planned: entries.length, ready: 0, pending: 0, failed: 0, readyBytes: 0, pendingBytes: 0 };
  for (const entry of entries) {
    if (entry.state === "ready") {
      totals.ready += 1;
      totals.readyBytes += entry.bytes;
    } else if (entry.state === "pending") {
      totals.pending += 1;
      totals.pendingBytes += entry.bytes;
    } else {
      totals.failed += 1;
    }
  }
  return totals;
}

const REMOVED_LOG_LIMIT = 5000;

/**
 * Numbers every change to the plan so a phone can ask for only what changed since the last time it looked.
 * An epoch that differs, or a position older than the log, gets the whole plan.
 */
export class PlanTracker {
  readonly epoch = randomUUID();
  seq = 0;
  private entries: OfflinePlanEntry[] = [];
  private changedAt = new Map<string, number>();
  private removedLog: { id: string; seq: number }[] = [];
  private floor = 0;

  get current(): readonly OfflinePlanEntry[] {
    return this.entries;
  }

  /** Returns true when anything differs from the plan this tracker held before. */
  update(next: OfflinePlanEntry[]): boolean {
    const before = new Map(this.entries.map((entry) => [entry.id, entry]));
    const nextIds = new Set(next.map((entry) => entry.id));
    const changed: string[] = [];
    for (const entry of next) {
      const old = before.get(entry.id);
      if (!old || old.state !== entry.state || old.bytes !== entry.bytes || old.v !== entry.v || old.preset !== entry.preset || old.tier !== entry.tier) {
        changed.push(entry.id);
      }
    }
    const removed = [...before.keys()].filter((id) => !nextIds.has(id));
    if (changed.length === 0 && removed.length === 0) {
      this.entries = next;
      return false;
    }
    this.seq += 1;
    for (const id of changed) this.changedAt.set(id, this.seq);
    for (const id of removed) {
      this.changedAt.delete(id);
      this.removedLog.push({ id, seq: this.seq });
    }
    if (this.removedLog.length > REMOVED_LOG_LIMIT) {
      const dropped = this.removedLog.splice(0, this.removedLog.length - REMOVED_LOG_LIMIT);
      this.floor = Math.max(this.floor, dropped[dropped.length - 1]!.seq);
    }
    this.entries = next;
    return true;
  }

  since(seq: number | null, epoch: string | null): { full: boolean; entries: OfflinePlanEntry[]; removed: string[] } {
    if (seq === null || epoch !== this.epoch || seq < this.floor) {
      return { full: true, entries: [...this.entries], removed: [] };
    }
    // A file that left and came back is only an entry: the phone applies removals last and would drop it again.
    const present = new Set(this.entries.map((entry) => entry.id));
    return {
      full: false,
      entries: this.entries.filter((entry) => (this.changedAt.get(entry.id) ?? 0) > seq),
      removed: this.removedLog.filter((item) => item.seq > seq && !present.has(item.id)).map((item) => item.id),
    };
  }
}
