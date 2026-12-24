import { formatBytes, formatCount } from "./format";
import { postInfoOf, SNOWFLAKES } from "./post-info";
import { FOLDER_PATTERN, folderNameFor, siteDef, siteForUrl } from "./sites";
import { SITE_IDS } from "./spec";
import type { JobSpec, SiteId } from "./spec";
import { parseTwitterArchiveEntry } from "./twitter-id";

const MAX_FOLDER_LEN = 64;
const DAY_MS = 24 * 3600_000;
const X_FIRST_MS = Date.UTC(2006, 0, 1);

/** Canonical site for a run or form spec: resolves named sites inside an "Other URL" target. */
export function siteOfSpec(spec: Pick<JobSpec, "site" | "account">): SiteId {
  if (spec.site !== "url") return spec.site;
  return siteForUrl(spec.account)?.id ?? "url";
}

/** Which site a gallery-dl archive entry belongs to, or null when unrecognized. */
export function archiveEntrySite(entry: string): SiteId | null {
  if (entry.startsWith("twitter")) return "x";
  if (entry.startsWith("instagram")) return "instagram";
  if (entry.startsWith("bluesky")) return "bluesky";
  if (entry.startsWith("pixiv")) return "pixiv";
  if (entry.startsWith("reddit")) return "reddit";
  if (entry.startsWith("tiktok")) return "tiktok";
  if (entry.startsWith("fapello")) return "url";
  return null;
}

/** Which site a gallery-dl metadata sidecar's `"category"` field names, or null. */
export function sidecarCategorySite(category: unknown): SiteId | null {
  if (typeof category !== "string") return null;
  switch (category.toLowerCase()) {
    case "twitter":
      return "x";
    case "instagram":
      return "instagram";
    case "bluesky":
      return "bluesky";
    case "pixiv":
      return "pixiv";
    case "reddit":
      return "reddit";
    case "tiktok":
      return "tiktok";
    case "fapello":
      return "url";
    default:
      return null;
  }
}

function cleanBase(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/\.+$/, "");
  return cleaned || "account";
}

/**
 * A folder name for `site` that avoids colliding with `taken` (matched case-insensitively).
 * Produces `<base>_<site>`, adding `_2`, `_3`, ... only if that name is already taken.
 */
export function disambiguatedFolderName(base: string, site: SiteId, taken: ReadonlySet<string>): string {
  const lowerTaken = new Set([...taken].map((name) => name.toLowerCase()));
  const root = cleanBase(base);
  const candidate = (suffix: string) => {
    const trimmed = root.slice(0, Math.max(1, MAX_FOLDER_LEN - suffix.length)).replace(/\.+$/, "") || "account";
    return `${trimmed}${suffix}`;
  };
  const first = candidate(`_${site}`);
  if (!lowerTaken.has(first.toLowerCase())) return first;
  for (let n = 2; n < 1000; n += 1) {
    const next = candidate(`_${site}_${n}`);
    if (!lowerTaken.has(next.toLowerCase())) return next;
  }
  return candidate(`_${site}_${Date.now().toString(36)}`);
}

/**
 * The account in a name `disambiguatedFolderName` made: "alice" of "alice_instagram" and "alice_instagram_2". An account
 * can really be called that, so this alone never says whose folder it is.
 */
export function baseOfDisambiguated(folder: string, site: SiteId): string | undefined {
  return new RegExp(`^(.+?)_${site}(?:_\\d+)?$`, "i").exec(folder)?.[1];
}

/** Whose the plain folder is, where a new account gets another: another site's, or one of the same site that was called so once. */
export const takenBy = (taken: { site: SiteId }, folder: string): string =>
  baseOfDisambiguated(folder, taken.site) === undefined ? siteDef(taken.site).label : "another account's";

/** Whether a download asked for its folder's own name, "alice_instagram", in place of the account's. An account can be called that. */
export function asksForFolderName(spec: Pick<JobSpec, "site" | "account" | "folder">): boolean {
  const folder = folderNameFor(spec);
  return spec.account.toLowerCase() === folder.toLowerCase() && SITE_IDS.some((site) => site !== "url" && baseOfDisambiguated(folder, site) !== undefined);
}

/** Post/media identifiers extracted from a folder's `archive.sqlite3`, grouped by site. */
export type ArchiveSiteIds = Record<Exclude<SiteId, "url">, Set<string>>;

/** Extracts site-scoped post/media IDs from gallery-dl archive entries for exact file matching. */
export function extractArchiveSiteIds(entries: Iterable<string>): ArchiveSiteIds {
  const ids: ArchiveSiteIds = {
    x: new Set(),
    instagram: new Set(),
    pixiv: new Set(),
    bluesky: new Set(),
    reddit: new Set(),
    tiktok: new Set(),
  };
  for (const entry of entries) {
    const tweet = parseTwitterArchiveEntry(entry);
    if (tweet) {
      ids.x.add(tweet.tweetId.toString());
      continue;
    }
    const ig = /^instagram(?:story_)?(\d+)(?:_(\d+))?$/.exec(entry);
    if (ig) {
      if (ig[1]) ids.instagram.add(ig[1]);
      if (ig[2]) ids.instagram.add(ig[2]);
      continue;
    }
    const px = /^pixiv(\d+)(?:_|\.)?/.exec(entry);
    if (px?.[1]) {
      ids.pixiv.add(px[1]);
      continue;
    }
    const bs = /^bluesky(.+?)(?:_\d+)?$/.exec(entry);
    if (bs?.[1]) {
      ids.bluesky.add(bs[1]);
      const tid = /([2-7a-z]{13})$/.exec(bs[1])?.[1];
      if (tid) ids.bluesky.add(tid);
      continue;
    }
    const rd = /^reddit([a-z0-9]+)/i.exec(entry);
    if (rd?.[1]) {
      ids.reddit.add(rd[1].toLowerCase());
      continue;
    }
    const tt = /^tiktok(?:story_)?(\d+)_/.exec(entry);
    if (tt?.[1]) ids.tiktok.add(tt[1]);
  }
  return ids;
}

const X_MEDIA_NAME = /^(\d{5,25})_\d{1,3}\./;
const X_SNOWFLAKE_NAME = /^(\d{15,20})_\d{1,3}\./;
const IG_MEDIA_NAME = /^(\d{15,22})(?:_(\d{15,22}))?\./;
const PIXIV_NAME = /^(\d{4,12})(?:_p\d+|_\d+)?\./;
const PIXIV_STRICT_NAME = /^(\d{4,12})_p\d+\./;
const BLUESKY_TID = /(?:^|_)([2-7a-z]{13})(?:_\d+)?\./;
const REDDIT_PREFIX = /^reddit_/i;
const REDDIT_SUBMISSION = /^(?:reddit_[^_]+_)?([a-z0-9]{5,10})(?:_|\.)/i;
// "<post id> <title>.<ext>", and "<user id> @<name> [<file id>].<ext>" for the account's own picture.
const TIKTOK_ID = /^(\d{5,25})(?:_\d{1,3})?[ .]/;

function isPlausibleXSnowflake(id: string): boolean {
  try {
    const ms = Number((BigInt(id) >> SNOWFLAKES.x.shift) + SNOWFLAKES.x.epoch);
    return ms >= X_FIRST_MS && ms <= Date.now() + DAY_MS;
  } catch {
    return false;
  }
}

function matchByArchive(name: string, sites: ReadonlySet<SiteId>, archiveIds: ArchiveSiteIds): SiteId | null {
  const hits: SiteId[] = [];
  if (sites.has("x") && archiveIds.x.size > 0) {
    const id = X_MEDIA_NAME.exec(name)?.[1];
    if (id && archiveIds.x.has(id)) hits.push("x");
  }
  if (sites.has("instagram") && archiveIds.instagram.size > 0) {
    const match = IG_MEDIA_NAME.exec(name);
    if (match && ((match[2] && archiveIds.instagram.has(match[2])) || (match[1] && archiveIds.instagram.has(match[1])))) {
      hits.push("instagram");
    }
  }
  if (sites.has("pixiv") && archiveIds.pixiv.size > 0) {
    const id = PIXIV_NAME.exec(name)?.[1];
    if (id && archiveIds.pixiv.has(id)) hits.push("pixiv");
  }
  if (sites.has("bluesky") && archiveIds.bluesky.size > 0) {
    const tid = BLUESKY_TID.exec(name)?.[1];
    if (tid && archiveIds.bluesky.has(tid)) hits.push("bluesky");
  }
  if (sites.has("reddit") && archiveIds.reddit.size > 0) {
    const id = REDDIT_SUBMISSION.exec(name)?.[1]?.toLowerCase();
    if (id && archiveIds.reddit.has(id)) hits.push("reddit");
  }
  if (sites.has("tiktok") && archiveIds.tiktok.size > 0) {
    const id = TIKTOK_ID.exec(name)?.[1];
    if (id && archiveIds.tiktok.has(id)) hits.push("tiktok");
  }
  return hits.length === 1 ? hits[0]! : null;
}

function matchByPattern(name: string, sites: ReadonlySet<SiteId>): SiteId | null {
  const hits: SiteId[] = [];
  if (sites.has("x")) {
    const id = X_SNOWFLAKE_NAME.exec(name)?.[1];
    if (id && isPlausibleXSnowflake(id)) hits.push("x");
  }
  if (sites.has("instagram")) {
    if (postInfoOf(name, "instagram") !== null) hits.push("instagram");
  }
  if (sites.has("pixiv")) {
    if (PIXIV_STRICT_NAME.test(name)) hits.push("pixiv");
  }
  if (sites.has("bluesky")) {
    if (/(?:^|_)[2-7a-z]{13}_\d+\./.test(name)) hits.push("bluesky");
  }
  if (sites.has("reddit")) {
    if (REDDIT_PREFIX.test(name)) hits.push("reddit");
  }
  if (sites.has("tiktok")) {
    if (postInfoOf(name, "tiktok") !== null) hits.push("tiktok");
  }
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * Identifies which site in `sites` owns `name`, using sidecar metadata first, then exact archive IDs,
 * then unambiguous filename patterns. Returns null when uncertain so nothing is moved by guesswork.
 */
export function classifyFileSite(
  name: string,
  sites: readonly SiteId[],
  archiveIds: ArchiveSiteIds,
  sidecarCategory?: unknown,
): SiteId | null {
  const allowed = new Set(sites);
  const fromSidecar = sidecarCategorySite(sidecarCategory);
  if (fromSidecar && allowed.has(fromSidecar)) return fromSidecar;
  const fromArchive = matchByArchive(name, allowed, archiveIds);
  if (fromArchive) return fromArchive;
  return matchByPattern(name, allowed);
}

/** One site's slice inside a split preview. The primary site (`keep: true`) stays in the original folder. */
export interface SplitGroup {
  site: SiteId;
  /** Existing folder when `keep` is true, or suggested destination folder when `keep` is false. */
  folder: string;
  keep: boolean;
  files: number;
  bytes: number;
  archiveEntries: number;
  runs: number;
}

/** Dry-run summary shown before splitting a folder that holds downloads from more than one site. */
export interface SplitPlan {
  source: string;
  groups: SplitGroup[];
  /** Files whose site could not be determined; they remain untouched in `source`. */
  unclassifiedFiles: number;
  unclassifiedBytes: number;
  /** True when the folder has entries in the local Google Drive catalog (moved files are hidden from the old folder locally). */
  onDrive: boolean;
}

/** Summary returned after a folder split completes. */
export interface SplitResult {
  source: string;
  keptSite: SiteId;
  created: Array<{
    site: SiteId;
    folder: string;
    files: number;
    runs: number;
    archiveEntries: number;
  }>;
  unclassifiedFiles: number;
}

/** Formats site labels in plain English, e.g. "X and Instagram". */
export function mixedSiteNames(sites: readonly SiteId[]): string {
  const labels = sites.map((site) => siteDef(site).label);
  if (labels.length <= 1) return labels[0] ?? "";
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}`;
}

/** One-line confirmation after a folder split completes. */
export function splitSummaryMessage(result: SplitResult): string {
  const kept = siteDef(result.keptSite).label;
  const parts = result.created.map(
    (entry) =>
      `${siteDef(entry.site).label} (${formatCount(entry.files)} ${entry.files === 1 ? "file" : "files"}) to ${entry.folder}`,
  );
  return `Split ${result.source}: kept ${kept} in ${result.source}, moved ${parts.join(", ")}.`;
}

/** What of a site's is in the folder, e.g. "12 files (3 MB) · 2 runs". */
export function splitGroupDetail({ files, bytes, runs }: Pick<SplitGroup, "files" | "bytes" | "runs">): string {
  const parts: string[] = [];
  if (files > 0) parts.push(`${formatCount(files)} ${files === 1 ? "file" : "files"} (${formatBytes(bytes)})`);
  else parts.push("0 files on disk");
  if (runs > 0) parts.push(`${formatCount(runs)} ${runs === 1 ? "run" : "runs"}`);
  return parts.join(" · ");
}

/** Why a new folder can't have this name, or null when it can. */
export function splitTargetProblem(name: string, source: string): string | null {
  const value = name.trim();
  if (!value) return "Enter a folder name.";
  if (!FOLDER_PATTERN.test(value) || value.endsWith(".")) return "Use 1–64 letters, numbers, dots, dashes or _.";
  if (value.toLowerCase() === source.toLowerCase()) return "Choose a different name from the original folder.";
  return null;
}
