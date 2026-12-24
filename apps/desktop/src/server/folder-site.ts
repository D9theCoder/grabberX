import "server-only";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AccountSource } from "@grabberx/shared/lib/gallery";
import { isOnePostRun, isPostLinkRun, postFolderOf, readSharedLink } from "@grabberx/shared/lib/shared-link";
import { isSinglesFolder, mayBeSingle, SINGLES_FOLDER } from "@grabberx/shared/lib/singles";
import { baseOfDisambiguated, disambiguatedFolderName, siteOfSpec } from "@grabberx/shared/lib/site-split";
import { folderNameFor, siteDef } from "@grabberx/shared/lib/sites";
import { oldTikTokFolders } from "@grabberx/shared/lib/tiktok";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import { isSameTake, takeAfter } from "@grabberx/shared/lib/update-take";
import type { SavedTake } from "@grabberx/shared/lib/update-take";
import type { JobSpec, Run, SiteId } from "@grabberx/shared/lib/spec";
import { askedForFolderName, folderSource, isMistaken } from "@/lib/folder-source";
import type { FolderSource } from "@/lib/folder-source";
import { folderKey, groupRunsByFolder, holdsOwnFiles, runsForFolder } from "@/lib/update-spec";
import { readArchiveEvidence } from "@/server/archive";
import { foldersOnRecord, peekAccountMarks, rememberSources, saveTakes } from "@/server/gallery-state";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { mapLimit } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { hasSingles, isKnownSingle } from "@/server/singles-list";
import { saveRun, updatePausedAccounts } from "@/server/store";
import { dropCheckResult } from "@/server/update-check-store";

const isDirectory = async (path: string) => (await stat(path).catch(() => null))?.isDirectory() ?? false;

export interface FolderSiteInfo {
  /** True when the folder exists on disk or has an active run creating it. */
  exists: boolean;
  /** Distinct sites belonging to this folder, its own first. */
  sites: SiteId[];
  /** The site that owns this folder, when known. */
  primarySite?: SiteId;
  /** True when two or more distinct sites are present in this folder's runs or archive. */
  mixed: boolean;
  /** Holds only the user's own files: a download goes in it only when they name it. */
  ownOnly?: boolean;
}

/** Whether "alice" is there beside "alice_instagram": then grabberX made that name, for the alice of another site. */
async function hasNamesake(mediaRoot: string, folder: string): Promise<boolean> {
  const bases = SITE_IDS.flatMap((site) => (site === "url" ? [] : (baseOfDisambiguated(folder, site) ?? [])));
  const there = await Promise.all(bases.map((base) => isValidFolderName(base) && !isReserved(base) && isDirectory(join(mediaRoot, base))));
  return there.some(Boolean);
}

/** What is known of a folder's account: `lib/folder-source.ts` decides, this gathers what it goes by. */
async function readFolderSource(mediaRoot: string, folder: string, runs: readonly Run[], active: readonly Run[]): Promise<FolderSource> {
  // Its files come from many pages, so no run of one says whose folder it is.
  if (isSinglesFolder(folder) && (await hasSingles())) return { sites: ["url"], guessed: false };
  const [archive, marks] = await Promise.all([readArchiveEvidence(mediaRoot, folder), peekAccountMarks(folder)]);
  const source = folderSource({
    folder,
    runs: runsForFolder(folder, runs),
    archive,
    active: active.map((run) => siteOfSpec(run.spec)),
    remembered: marks.source,
    shown: marks.site,
    beside: await hasNamesake(mediaRoot, folder),
  });
  const take = marks.take && takeSince(marks.take, runsForFolder(folder, runs));
  const known = { ...source, ...(take ? { take } : {}), ...(marks.gap ? { gap: marks.gap } : {}), ...(archive.stories ? { stories: true as const } : {}) };
  if (!marks.own) return known;
  return known.guessed || known.source?.account === undefined ? { ...known, source: undefined, guessed: false, own: true } : { ...known, own: true };
}

/** A download the user started later, with other choices, is the newer word on what the account's updates take. */
function takeSince(saved: SavedTake, runs: readonly Run[]): SavedTake {
  const since = runs.filter((run) => !run.spec.simulate && !isOnePostRun(run.spec) && !askedForFolderName(run) && Date.parse(run.startedAt ?? "") > saved.at);
  const take = takeAfter(saved, since.map((run) => run.spec));
  return isSameTake(take, saved) ? saved : { ...take, at: saved.at };
}

const activeIn = (folder: string) =>
  runQueue.list().filter((run) => !run.spec.simulate && !isPostLinkRun(run.spec) && folderKey(folderNameFor(run.spec)) === folderKey(folder));

/**
 * Whose account each folder is, for updates and pages, by `folderKey`. What is new is kept in `gallery.json` (one write
 * for all of them), so it outlives the run history; a phone's reads pass `save: false`. `runs` is the whole history.
 */
export async function settleFolderSources(
  mediaRoot: string,
  folders: readonly string[],
  runs: readonly Run[],
  { save = true } = {},
): Promise<Map<string, FolderSource>> {
  const history = groupRunsByFolder(runs);
  const found = await mapLimit([...folders], 8, async (folder) => {
    if (!isValidFolderName(folder) || isReserved(folder)) return null;
    return { folder, source: await readFolderSource(mediaRoot, folder, history.get(folderKey(folder)) ?? [], activeIn(folder)) };
  });
  const known = found.filter((item) => item !== null);
  const result = new Map(known.map(({ folder, source }) => [folderKey(folder), source]));
  if (!save) return result;
  await resumeMistaken(known.map(({ folder, source }) => ({ folder, source, runs: history.get(folderKey(folder)) ?? [] })));
  await saveTakes(known.flatMap(({ folder, source: { take } }) => (take ? [{ folder, take }] : []))).catch((error: unknown) => console.warn("grabberX: could not keep what an account's updates take.", error));
  await rememberSources(
    known.flatMap(({ folder, source: { source, guessed } }) =>
      // A name that only looks like the account is asked for again, so an update can say that it assumed it.
      source ? [{ folder, source: guessed ? { site: source.site } : source }] : [],
    ),
  );
  return result;
}

/**
 * Takes back the pause an account got because its folder's name was asked for in place of its own. Once for each such
 * run, so a pause the person makes later stays.
 */
async function resumeMistaken(folders: ReadonlyArray<{ folder: string; source: FolderSource; runs: readonly Run[] }>): Promise<void> {
  const mistaken = folders.flatMap(({ folder, source, runs }) => {
    const wrong = runs.filter((run) => run.pausedAccount && isMistaken(run, source.source));
    return wrong.length > 0 ? [{ folder, wrong }] : [];
  });
  if (mistaken.length === 0) return;
  try {
    const keys = new Set(mistaken.map(({ folder }) => folderKey(folder)));
    await updatePausedAccounts((current) => current.filter((name) => !keys.has(folderKey(name))));
    for (const { folder, wrong } of mistaken) {
      dropCheckResult(folder);
      for (const run of wrong) await saveRun({ ...run, pausedAccount: false });
    }
  } catch (error) {
    console.warn("grabberX: could not resume the updates of an account that was asked for by its folder's name.", error);
  }
}

/**
 * Inspects which site(s) belong to `folder` using real account runs, active queued/running jobs, `archive.sqlite3`,
 * and what `gallery.json` remembers.
 */
export async function detectFolderSites(
  mediaRoot: string,
  folder: string,
  runs: readonly Run[],
): Promise<FolderSiteInfo & { source?: AccountSource }> {
  const nothing = { exists: false, sites: [], mixed: false };
  if (!isValidFolderName(folder) || isReserved(folder)) return nothing;
  let dir: string;
  try {
    dir = resolveAccountDir(mediaRoot, folder);
  } catch {
    return nothing;
  }
  const active = activeIn(folder);
  if (!(await isDirectory(dir)) && active.length === 0) return nothing;
  const from = await readFolderSource(mediaRoot, folder, runs, active);
  const { sites, source } = from;
  return { exists: true, sites, primarySite: sites[0], mixed: sites.length >= 2, ...(source ? { source } : {}), ...(holdsOwnFiles(from) ? { ownOnly: true } : {}) };
}

/** The one folder that is known to be this account's, whatever it is called: it may have been renamed, or the account was. */
async function homeOf(mediaRoot: string, wanted: { site: SiteId; account: string }): Promise<string | undefined> {
  const keys = await foldersOnRecord(wanted);
  if (keys.size === 0) return undefined;
  const names = await readdir(mediaRoot, { withFileTypes: true }).catch(() => []);
  const here = names.filter((entry) => entry.isDirectory() && keys.has(folderKey(entry.name)) && isValidFolderName(entry.name) && !isReserved(entry.name));
  return here.length === 1 ? here[0]!.name : undefined;
}

export type DownloadFolderResolution =
  | { ok: true; folder: string; collidedWith?: { folder: string; site: SiteId } }
  | { ok: false; error: string };

/**
 * Resolves the destination folder for a new download so two sites with the same username never silently
 * overwrite each other's update target:
 * - No explicit folder override: keeps `<username>` unless that folder already belongs to a different site,
 *   in which case it routes to `<username>_<site>` (reusing it if it already holds that site).
 * - One post's link goes beside the account's other files, or to that same `<username>_<site>`.
 * - A TikTok account from when it was a pasted link goes on in the folder it has (`tiktok.com__<username>`, or `m.tiktok.com__`), so its files
 *   are never in two places.
 * - An account that is known to be in another folder goes there, whichever of the two was renamed. A folder whose
 *   account had this username once isn't taken for the one that has it now.
 * - Explicit folder override: refuses if that folder already holds a different site's downloads.
 */
export async function resolveDownloadFolder(
  spec: Pick<JobSpec, "site" | "account" | "folder" | "postId">,
  mediaRoot: string,
  runs: readonly Run[],
): Promise<DownloadFolderResolution> {
  if (mayBeSingle(spec) && (await isKnownSingle(spec.account))) return { ok: true, folder: SINGLES_FOLDER };
  const targetSite = siteOfSpec(spec);
  // One post's link names its account's folder by itself (`postFolderOf`), so that is no choice of the user's.
  const post = isPostLinkRun(spec) ? readSharedLink(spec.account) : null;
  const tiktok = targetSite !== "tiktok" ? undefined : post ? post.account?.input : spec.site === "tiktok" ? spec.account : undefined;
  const old = tiktok ? oldTikTokFolders(tiktok) : [];
  const named = spec.folder?.trim();
  // A phone from before TikTok was a site names a post's folder the old way, which is no choice of the user's either.
  const own = post && (!named || old.some((folder) => folderKey(named) === folderKey(folder)));
  const baseFolder = own ? postFolderOf(post) : folderNameFor(spec);
  const explicit = post ? folderKey(baseFolder) !== folderKey(postFolderOf(post)) : Boolean(named);
  if (post && (explicit || !post.account)) return { ok: true, folder: baseFolder };
  const existing = await detectFolderSites(mediaRoot, baseFolder, runs);
  const username = post ? post.account?.input : spec.site === "url" ? undefined : spec.account;
  /** Whether a folder is on record as another account's of the same site. */
  const isOthers = ({ source }: { source?: AccountSource }) =>
    !explicit && username !== undefined && source?.site === targetSite && source.account !== undefined && source.account.toLowerCase() !== username.toLowerCase();
  if (!explicit && username !== undefined && !(existing.exists && existing.primarySite === targetSite && !isOthers(existing))) {
    const home = await homeOf(mediaRoot, { site: targetSite, account: username });
    if (home) return { ok: true, folder: home };
  }
  if (!explicit && !(existing.exists && existing.primarySite === "tiktok")) {
    for (const folder of old) {
      const before = await detectFolderSites(mediaRoot, folder, runs);
      if (before.exists && before.sites.includes("tiktok")) return { ok: true, folder };
    }
  }

  const fits = (folder: FolderSiteInfo & { source?: AccountSource }) => !folder.exists || (!folder.ownOnly && !isOthers(folder) && (folder.sites.length === 0 || folder.sites.includes(targetSite)));
  if (fits(existing) || (explicit && existing.ownOnly)) return { ok: true, folder: baseFolder };

  const existingSite = existing.primarySite ?? targetSite;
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
    if (fits(check)) {
      return { ok: true, folder: candidate, ...(existing.ownOnly ? {} : { collidedWith: { folder: baseFolder, site: existingSite } }) };
    }
    taken.add(candidate);
  }

  return {
    ok: false,
    error: `"${baseFolder}" already holds ${siteDef(existingSite).label} downloads. Choose a different folder name in Options → Folder name.`,
  };
}

/** The site's number for an account, where the folder it goes to is on record as that account's. */
export async function knownNumber(folder: string, { site, account }: Pick<JobSpec, "site" | "account">): Promise<string | undefined> {
  const { source } = await peekAccountMarks(folder);
  return source?.site === site && source.account?.toLowerCase() === account.toLowerCase() ? source.id : undefined;
}
