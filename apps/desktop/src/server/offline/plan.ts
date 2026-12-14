import "server-only";
import { randomUUID } from "node:crypto";
import { estimateOfflineBytes } from "@grabberx/shared/lib/offline";
import type {
  OfflineIndexFile,
  OfflinePlanEntry,
  OfflinePlanTotals,
  OfflineQuality,
} from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";

const MAX_SKIPPED_RUN = 200;

export type CopyOutcome = { state: "ready"; bytes: number } | { state: "failed" } | { state: "pending" };

export interface PlanInput {
  files: readonly OfflineIndexFile[];
  /** True when `files` is already in `comparePlanOrder`, which skips a sort that costs a second on a large library. */
  sorted?: boolean;
  quality: OfflineQuality;
  budgetBytes: number;
  copyOf: (file: OfflineIndexFile) => CopyOutcome;
}

/** Newest first: the post id in a file name grows with time. The phone sorts with the same rule. */
export function comparePlanOrder(a: Pick<OfflineIndexFile, "filename" | "id">, b: Pick<OfflineIndexFile, "filename" | "id">): number {
  const byName = compareNames(b.filename, a.filename);
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function pathInAccount(file: Pick<OfflineIndexFile, "folder" | "filename">): string {
  return file.folder ? `${file.folder}/${file.filename}` : file.filename;
}

/**
 * The files a phone should keep a copy of: newest first, until the budget is used up. A copy that is ready counts its
 * real size, one that is not counts the estimate. A file that cannot be converted is listed but takes no room.
 */
export function buildOfflinePlan({ files, sorted = false, quality, budgetBytes, copyOf }: PlanInput): OfflinePlanEntry[] {
  const ordered = sorted ? files : [...files].sort(comparePlanOrder);
  const entries: OfflinePlanEntry[] = [];
  let used = 0;
  let skipped = 0;
  for (const file of ordered) {
    const outcome = copyOf(file);
    const base = { id: file.id, account: file.account, path: pathInAccount(file), v: file.v, kind: file.kind };
    if (outcome.state === "failed") {
      entries.push({ ...base, bytes: 0, state: "failed" });
      continue;
    }
    const bytes = outcome.state === "ready" ? outcome.bytes : estimateOfflineBytes(file, quality);
    // A file too big for what is left is skipped, so one huge video at the top cannot empty the whole plan.
    if (used + bytes > budgetBytes) {
      // Past the budget nearly everything is skipped, so stop looking once a long run of files has not fit.
      if ((skipped += 1) >= MAX_SKIPPED_RUN) break;
      continue;
    }
    skipped = 0;
    used += bytes;
    entries.push({ ...base, bytes, state: outcome.state });
  }
  return entries;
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
      if (!old || old.state !== entry.state || old.bytes !== entry.bytes || old.v !== entry.v) changed.push(entry.id);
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
