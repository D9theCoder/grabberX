import "server-only";
import { stat } from "node:fs/promises";
import { isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { disambiguatedFolderName, siteOfSpec } from "@grabberx/shared/lib/site-split";
import { folderNameFor, siteDef } from "@grabberx/shared/lib/sites";
import type { JobSpec, Run, SiteId } from "@grabberx/shared/lib/spec";
import { folderKey, runsForFolder } from "@/lib/update-spec";
import { readArchiveSites } from "@/server/archive";
import { peekAccountMarks } from "@/server/gallery-state";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { runQueue } from "@/server/run-queue";

const isDirectory = async (path: string) => (await stat(path).catch(() => null))?.isDirectory() ?? false;

export interface FolderSiteInfo {
  /** True when the folder exists on disk or has an active run creating it. */
  exists: boolean;
  /** Distinct sites belonging to this folder, oldest/primary site first. */
  sites: SiteId[];
  /** Oldest/original site that owns this folder, when known. */
  primarySite?: SiteId;
  /** True when two or more distinct sites are present in this folder's runs or archive. */
  mixed: boolean;
}

/**
 * Inspects which site(s) belong to `folder` using real account runs (oldest first), active queued/running
 * jobs, `archive.sqlite3`, and the remembered site in `gallery.json`.
 */
export async function detectFolderSites(
  mediaRoot: string,
  folder: string,
  runs: readonly Run[],
): Promise<FolderSiteInfo> {
  if (!isValidFolderName(folder) || isReserved(folder)) {
    return { exists: false, sites: [], mixed: false };
  }
  let dir: string;
  try {
    dir = resolveAccountDir(mediaRoot, folder);
  } catch {
    return { exists: false, sites: [], mixed: false };
  }

  const key = folderKey(folder);
  const activeRuns = runQueue
    .list()
    .filter((run) => !run.spec.simulate && !isPostLinkRun(run.spec) && folderKey(folderNameFor(run.spec)) === key);
  const onDisk = await isDirectory(dir);
  const exists = onDisk || activeRuns.length > 0;
  if (!exists) return { exists: false, sites: [], mixed: false };

  const sites: SiteId[] = [];
  const push = (site: SiteId | undefined) => {
    if (site && !sites.includes(site)) sites.push(site);
  };

  // Real account runs, oldest first so the original profile keeps the original folder name.
  const history = runsForFolder(folder, runs).filter((run) => !run.spec.simulate && !isPostLinkRun(run.spec));
  for (let i = history.length - 1; i >= 0; i -= 1) {
    push(siteOfSpec(history[i]!.spec));
  }
  for (const active of activeRuns) {
    push(siteOfSpec(active.spec));
  }

  if (onDisk) {
    for (const site of await readArchiveSites(mediaRoot, folder)) {
      push(site);
    }
  }

  // Fallback when both runs and archive have no site clues yet (e.g. pruned history on an older folder).
  if (sites.length === 0) {
    const marks = await peekAccountMarks(folder);
    push(marks.site);
  }

  return {
    exists: true,
    sites,
    primarySite: sites[0],
    mixed: sites.length >= 2,
  };
}

export type DownloadFolderResolution =
  | { ok: true; folder: string; collidedWith?: { folder: string; site: SiteId } }
  | { ok: false; error: string };

/**
 * Resolves the destination folder for a new download so two sites with the same username never silently
 * overwrite each other's update target:
 * - No explicit folder override: keeps `<username>` unless that folder already belongs to a different site,
 *   in which case it routes to `<username>_<site>` (reusing it if it already holds that site).
 * - Explicit folder override: refuses if that folder already holds a different site's downloads.
 */
export async function resolveDownloadFolder(
  spec: Pick<JobSpec, "site" | "account" | "folder" | "postId">,
  mediaRoot: string,
  runs: readonly Run[],
): Promise<DownloadFolderResolution> {
  const baseFolder = folderNameFor(spec);
  if (isPostLinkRun(spec)) return { ok: true, folder: baseFolder };

  const targetSite = siteOfSpec(spec);
  const explicit = Boolean(spec.folder?.trim());
  const existing = await detectFolderSites(mediaRoot, baseFolder, runs);

  if (!existing.exists || existing.sites.length === 0 || existing.sites.includes(targetSite)) {
    return { ok: true, folder: baseFolder };
  }

  const existingSite = existing.primarySite ?? existing.sites[0]!;
  if (explicit) {
    return {
      ok: false,
      error: `"${baseFolder}" already holds ${siteDef(existingSite).label} downloads. Choose a different folder name in Options → Folder name.`,
    };
  }

  const taken = new Set<string>([baseFolder]);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = disambiguatedFolderName(baseFolder, targetSite, taken);
    if (isReserved(candidate)) {
      taken.add(candidate);
      continue;
    }
    const check = await detectFolderSites(mediaRoot, candidate, runs);
    if (!check.exists || check.sites.length === 0 || check.sites.includes(targetSite)) {
      return { ok: true, folder: candidate, collidedWith: { folder: baseFolder, site: existingSite } };
    }
    taken.add(candidate);
  }

  return {
    ok: false,
    error: `"${baseFolder}" already holds ${siteDef(existingSite).label} downloads. Choose a different folder name in Options → Folder name.`,
  };
}
