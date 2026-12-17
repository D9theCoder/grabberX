/**
 * An update that doesn't walk the whole account: only its newest files, only posts from a date on, or only posts
 * between two dates. Both the PC and the phone build the update as usual and then narrow it here, so a limited update
 * keeps the account's own settings (media, layout, cookies) and only changes how far it reaches.
 */
import { z } from "zod";
import { formatCount } from "./format";
import { isoDateSchema } from "./spec-schema";
import type { JobSpec } from "./spec";

export type UpdateLimit =
  /** The newest `files` files the account has, new or not; files already here are skipped and still count. */
  | { kind: "newest"; files: number }
  /** Posts from `from` up to today. */
  | { kind: "since"; from: string }
  /** Posts between two dates; either end may be open. */
  | { kind: "between"; from?: string; to?: string };

export const NEWEST_FILE_CHOICES = [1, 10, 50, 200] as const;

export const updateLimitSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("newest"), files: z.number().int().min(1, "Use 1 to 100000 files.").max(100_000, "Use 1 to 100000 files.") }),
    z.strictObject({ kind: z.literal("since"), from: isoDateSchema }),
    z.strictObject({ kind: z.literal("between"), from: isoDateSchema.optional(), to: isoDateSchema.optional() }),
  ])
  .refine((limit) => limit.kind !== "between" || limit.from !== undefined || limit.to !== undefined, "Choose at least one date.")
  .refine((limit) => limit.kind !== "between" || !limit.from || !limit.to || limit.from <= limit.to, "Start date is after end date.");

/**
 * The update narrowed to the limit. Newest files keeps the update's own stop at posts already here, so it never fetches
 * more than a normal update would. A date window drops that stop: an older window lies past the newest post here, and
 * the date filter already bounds the walk.
 */
export function applyUpdateLimit(spec: JobSpec, limit: UpdateLimit): JobSpec {
  const advanced = { ...spec.advanced };
  const next: JobSpec = { ...spec, advanced };
  delete next.dateFrom;
  delete next.dateTo;
  delete advanced.range;
  if (limit.kind === "newest") {
    advanced.range = limit.files;
    return next;
  }
  delete advanced.abortAfterSkipped;
  delete advanced.sincePostId;
  delete advanced.sinceTime;
  if (limit.kind === "since") next.dateFrom = limit.from;
  else {
    if (limit.from) next.dateFrom = limit.from;
    if (limit.to) next.dateTo = limit.to;
  }
  return next;
}

/** "the newest 10 files", "posts since 2026-12-01", "posts from 2026-01-01 to 2026-06-30", "posts up to 2025-12-31". */
export function describeUpdateLimit(limit: UpdateLimit): string {
  if (limit.kind === "newest") return limit.files === 1 ? "the newest file" : `the newest ${formatCount(limit.files)} files`;
  if (limit.kind === "since") return `posts since ${limit.from}`;
  if (limit.from && limit.to) return `posts from ${limit.from} to ${limit.to}`;
  return limit.from ? `posts since ${limit.from}` : `posts up to ${limit.to}`;
}
