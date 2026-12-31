/**
 * Changes a phone made while its PC was away, and how the PC takes them in (ADR-60). Each says what the phone last saw of
 * what it changes, so the PC can tell its own newer state from the one the person decided on.
 */
import { z } from "zod";
import { driveSettingsPatchSchema } from "./drive";
import { phoneSettingsPatchSchema } from "./mobile-actions";
import type { PhonePermission } from "./mobile-actions";
import type { SplitResult } from "./site-split";
import { SITE_IDS } from "./spec";

const folder = z.string().trim().min(1).max(64);
const linked = z.strictObject({ site: z.enum(SITE_IDS), account: z.string().max(2048) });
const values = z.record(z.string(), z.unknown());

/** Files in one change; a bigger selection is several. */
export const QUEUED_FILES = 500;
/** Room for that many files with long paths. */
export const QUEUED_BODY_BYTES = 1024 * 1024;

export const queuedChangeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("account.pause"), account: folder, paused: z.boolean() }),
  // `saw`: the account it had, null when the phone didn't know of one.
  z.strictObject({ action: z.literal("account.set"), account: folder, linked, saw: z.strictObject({ site: z.enum(SITE_IDS), account: z.string().max(2048) }).nullable() }),
  // `saw`: the same settings as they were.
  z.strictObject({ action: z.literal("settings.save"), patch: phoneSettingsPatchSchema, saw: values }),
  z.strictObject({ action: z.literal("drive.save"), patch: driveSettingsPatchSchema.strict(), saw: values }),
  z.strictObject({ action: z.literal("account.rename"), account: folder, to: folder }),
  z.strictObject({ action: z.literal("account.split"), account: folder, saw: z.array(z.enum(SITE_IDS)).max(SITE_IDS.length) }),
  // `v`: the file's version, as the library's list has it.
  z.strictObject({ action: z.literal("files.delete"), account: folder, files: z.array(z.strictObject({ path: z.string().min(1).max(1024), v: z.string().max(64) })).min(1).max(QUEUED_FILES) }),
  z.strictObject({ action: z.literal("account.delete"), account: folder, saw: z.strictObject({ files: z.number().int().min(0), stamp: z.string().max(64) }) }),
]);
export type QueuedChange = z.infer<typeof queuedChangeSchema>;

export const queuedRequestSchema = z.strictObject({ id: z.string().regex(/^[0-9a-f]{32}$/), change: queuedChangeSchema });

/** The same switches as when the PC is there; it checks them when it takes the change in, not when it was made. */
export const QUEUED_PERMISSION: Record<QueuedChange["action"], PhonePermission> = {
  "account.pause": "canChangeSettings",
  "account.set": "canManageFiles",
  "settings.save": "canChangeSettings",
  "drive.save": "canChangeSettings",
  "account.rename": "canManageFiles",
  "account.split": "canManageFiles",
  "files.delete": "canManageFiles",
  "account.delete": "canManageFiles",
};

/**
 * What became of a change. `done`: it is so now, by this change or already. `later`: something is using the folder, so it is
 * asked again. `ask`: the PC changed it too, and `now` is the change that takes that into account, sent once the person says
 * yes. `no`: it can't be done, and `why` says so.
 */
export type QueuedOutcome =
  | { state: "done"; note?: string; folder?: string; deleted?: string[]; split?: SplitResult }
  | { state: "later"; why: string }
  | { state: "ask"; why: string; now: QueuedChange; deleted?: string[] }
  | { state: "no"; why: string };
export type QueuedAnswer = { ok: true; outcome: QueuedOutcome };

/** A mark of an account's files that differs when one came, went or changed, whatever order they are listed in. */
export function filesStamp(files: Iterable<{ id: string; v: string }>, account: string): string {
  // The folder's own name and case are left out: a rename doesn't change what is in it.
  let [low, high] = [0, 0];
  for (const { id, v } of files) {
    let [a, b] = [0x811c9dc5, 0x1000193];
    const text = `${id.slice(account.length + 1)}|${v}`;
    for (let at = 0; at < text.length; at += 1) {
      const code = text.charCodeAt(at);
      a = Math.imul(a ^ code, 0x01000193);
      b = Math.imul(b ^ code, 0x5bd1e995);
    }
    low = (low + (a >>> 0)) % 2 ** 32;
    high = (high + (b >>> 0)) % 2 ** 32;
  }
  return `${low.toString(16)}-${high.toString(16)}`;
}

/** Equal as JSON, whatever order an object's keys come in. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a, b].map((value) => Object.entries(value).filter(([, item]) => item !== undefined)) as [[string, unknown][], [string, unknown][]];
  return left.length === right.length && left.every(([key, value]) => sameValue(value, (b as Record<string, unknown>)[key]));
}
