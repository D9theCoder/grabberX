import { DEFAULT_PLAN_TIER } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile, OfflineOrder, OfflinePlanEntry, OfflinePlanResponse } from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";

/** What the PC wants this phone to keep, built up from its first answer and the changes after it. */
export interface Plan {
  epoch: string;
  seq: number;
  entries: Map<string, OfflinePlanEntry>;
  /** `entries` newest first. */
  ordered: OfflinePlanEntry[];
  info: Omit<OfflinePlanResponse, "ok" | "enabled" | "epoch" | "seq" | "full" | "entries" | "removed">;
}

/** A copy saved on the phone. */
export interface HeldCopy {
  name: string;
  preset: string;
  bytes: number;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Newest first by the post id in the file name, the rule the PC plans with. */
function newestFirst(a: OfflinePlanEntry, b: OfflinePlanEntry): number {
  return compareNames(baseName(b.path), baseName(a.path)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * The order the PC planned in: its tiers (favorites, then accounts by priority), then newest, oldest or smallest first.
 * A PC from before tiers sends neither, which is newest first.
 */
export function planOrder(order: OfflineOrder | undefined): (a: OfflinePlanEntry, b: OfflinePlanEntry) => number {
  return (a, b) => {
    const tiers = (a.tier ?? DEFAULT_PLAN_TIER) - (b.tier ?? DEFAULT_PLAN_TIER);
    if (tiers !== 0) return tiers;
    if (order === "oldest") return newestFirst(b, a);
    if (order === "smallest" && a.bytes !== b.bytes) return a.bytes - b.bytes;
    return newestFirst(a, b);
  };
}

export function applyPlan(previous: Plan | null, response: OfflinePlanResponse): Plan {
  const { ok: _ok, enabled: _enabled, epoch, seq, full, entries, removed, ...info } = response;
  if (full || !previous) {
    return { epoch, seq, info, entries: new Map(entries.map((entry) => [entry.id, entry])), ordered: entries };
  }
  if (entries.length === 0 && removed.length === 0) return { ...previous, epoch, seq, info };
  const next = new Map(previous.entries);
  for (const entry of entries) next.set(entry.id, entry);
  for (const id of removed) next.delete(id);
  // Most changes are a copy becoming ready, which leaves its entry where it was. Sorting thousands again for each
  // held up the app every few seconds while the PC was preparing.
  // A file whose tier changed moves to its new place; one that only became ready stays where it was.
  const moved = (entry: OfflinePlanEntry) => {
    const old = previous.entries.get(entry.id);
    return old?.path !== entry.path || old.tier !== entry.tier;
  };
  const kept: OfflinePlanEntry[] = [];
  for (const old of previous.ordered) {
    const entry = next.get(old.id);
    if (entry && !moved(entry)) kept.push(entry);
  }
  const compare = planOrder(info.order);
  const added = entries.filter((entry) => next.get(entry.id) === entry && moved(entry));
  return { epoch, seq, info, entries: next, ordered: insert(kept, added.sort(compare), compare) };
}

/** `added` put into `kept`, both in plan order. Each place is found by halving, as few are new at a time. */
function insert(
  kept: OfflinePlanEntry[],
  added: readonly OfflinePlanEntry[],
  compare: (a: OfflinePlanEntry, b: OfflinePlanEntry) => number,
): OfflinePlanEntry[] {
  if (added.length === 0) return kept;
  const ordered: OfflinePlanEntry[] = [];
  let from = 0;
  for (const entry of added) {
    let low = from;
    let high = kept.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (compare(kept[middle]!, entry) < 0) low = middle + 1;
      else high = middle;
    }
    for (; from < low; from++) ordered.push(kept[from]!);
    ordered.push(entry);
  }
  for (; from < kept.length; from++) ordered.push(kept[from]!);
  return ordered;
}

/** 53 bits from two FNV-style lanes: plenty to keep tens of thousands of files apart. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0");
}

// The hash is a loop over every character, in an engine with no compiler, and each sync round asks about every file
// again. A changed file arrives as a new object, so an answer can be kept with the object it was asked about.
const keys = new WeakMap<object, string>();

/** Names one version of one file on the phone's disk, whatever its path looks like. */
export function fileKey(file: Pick<OfflineIndexFile, "id" | "v">): string {
  let key = keys.get(file);
  if (key === undefined) keys.set(file, (key = hash(`${file.id}|${file.v}`)));
  return key;
}

export const PART_SUFFIX = ".part";

/**
 * A finished copy is `<key>.<preset>.<bytes>`, so listing the folder says what is held without a database
 * that could disagree with the disk. While it downloads it is `<key>.<preset>.part`.
 */
export function copyFileName(key: string, preset: string, bytes: number): string {
  return `${key}.${preset}.${bytes}`;
}

export function readCopies(names: readonly string[]): Map<string, HeldCopy> {
  const held = new Map<string, HeldCopy>();
  for (const name of names) {
    const match = /^([0-9a-f]{16})\.([a-z0-9-]+)\.(\d+)$/.exec(name);
    if (match) held.set(match[1]!, { name, preset: match[2]!, bytes: Number(match[3]) });
  }
  return held;
}

/** The preset a copy of this entry is made at: its account's own, or the plan's for its kind. */
export function presetOf(plan: Plan, entry: Pick<OfflinePlanEntry, "kind" | "preset">): string | undefined {
  return entry.preset ?? (entry.kind === "image" ? plan.info.imagePreset : plan.info.videoPreset);
}

/**
 * Files on the phone the plan no longer wants: dropped from it, changed on the PC, or made at another quality.
 * Half-downloaded files are kept only while their copy is still wanted.
 */
export function staleNames(plan: Plan, names: readonly string[]): string[] {
  const wanted = new Set<string>();
  for (const entry of plan.entries.values()) {
    const preset = presetOf(plan, entry);
    if (preset) wanted.add(`${fileKey(entry)}.${preset}`);
  }
  return names.filter((name) => !wanted.has(name.slice(0, name.lastIndexOf("."))));
}

/** The ready copies still to fetch, newest first, within the room the PC gave this phone. */
export function nextDownloads(
  plan: Plan,
  held: ReadonlyMap<string, HeldCopy>,
  skip: (entry: OfflinePlanEntry) => boolean,
  limit: number,
): OfflinePlanEntry[] {
  let used = 0;
  for (const copy of held.values()) used += copy.bytes;
  const todo: OfflinePlanEntry[] = [];
  for (const entry of plan.ordered) {
    if (todo.length >= limit) break;
    if (entry.state !== "ready") continue;
    const preset = presetOf(plan, entry);
    if (!preset || held.get(fileKey(entry))?.preset === preset || skip(entry)) continue;
    if (used + entry.bytes > plan.info.budgetBytes) break;
    used += entry.bytes;
    todo.push(entry);
  }
  return todo;
}

/**
 * What the copy route's status means for the phone:
 * `later` the PC is still making it, `never` it can't make it, `revoked` the phone was removed,
 * `refused` it left the selection, `retry` anything else.
 */
export type CopyStatus = "ready" | "later" | "never" | "revoked" | "refused" | "retry";

export function copyStatus(status: number): CopyStatus {
  if (status === 200 || status === 206) return "ready";
  if (status === 202) return "later";
  if (status === 422 || status === 501) return "never";
  if (status === 401) return "revoked";
  if (status === 403 || status === 404) return "refused";
  return "retry";
}
