import { isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { asksForFolderName, baseOfDisambiguated, siteOfSpec } from "@grabberx/shared/lib/site-split";
import { siteDef, validateAccount } from "@grabberx/shared/lib/sites";
import { oldTikTokFolder } from "@grabberx/shared/lib/tiktok";
import type { AccountSource, HistoryGap } from "@grabberx/shared/lib/gallery";
import type { Run, SiteId } from "@grabberx/shared/lib/spec";
import type { SavedTake } from "@grabberx/shared/lib/update-take";

/** "Stop when caught up": gallery-dl stops after this many files the account already has (DESIGN §6). */
export const CAUGHT_UP_AFTER = 20;

/** What a folder's own files say: the sites its archive names, and whether it holds entries of others too. */
export interface ArchiveEvidence {
  sites: readonly SiteId[];
  other: boolean;
  /** Absent when it holds no stories. */
  stories?: true;
}

export interface FolderEvidence {
  folder: string;
  /** The folder's runs, newest first (`runsForFolder`). */
  runs: readonly Run[];
  archive: ArchiveEvidence;
  /** Sites of runs that are queued or running for it now. */
  active?: readonly SiteId[];
  /** What was settled before (`gallery.json`). */
  remembered?: AccountSource;
  /** The site its page last showed, from before the source itself was kept. */
  shown?: SiteId;
  /** Whether the folder of the same name without its "_instagram" is there too, which is why this one got it. */
  beside?: boolean;
}

export interface FolderSource {
  /** Every site with files here, the folder's own first. */
  sites: SiteId[];
  /** Whose folder it is. Later runs of another site in it never change that. */
  source?: AccountSource;
  /** The account isn't on record: it is read off the folder's name. */
  guessed: boolean;
  /** Posts that runs no longer in the history left out. */
  gap?: HistoryGap;
  /** Its archive holds stories, so they were downloaded once, also when no run says so any more. */
  stories?: true;
  /** What its updates take, where the user set that, with what was downloaded since. */
  take?: SavedTake;
  /** The user made the folder for files of their own (ADR-45), so its name is never read as an account's. */
  own?: boolean;
}

/** The named site of a source: a profile's page under "Other URL" still belongs to that site. */
export const siteOfSource = ({ site, account }: AccountSource): SiteId => (account === undefined ? site : siteOfSpec({ site, account }));

const isPreview = (run: Run) => run.spec.simulate;

/**
 * Whether a run is the first of an update that took a folder for the X account of the same name (1.2.11 and before).
 * An update of a real X account goes on from its newest saved post, or meets files it has; that one had none of either.
 */
function isGuessedX({ spec, counts }: Run, folder: string): boolean {
  const { abortAfterSkipped, sincePostId, sinceTime } = spec.advanced;
  return (
    spec.site === "x" && counts.skipped === 0 && !spec.folder && !spec.postId && abortAfterSkipped === CAUGHT_UP_AFTER && !sincePostId && !sinceTime &&
    spec.account.toLowerCase() === folder.toLowerCase()
  );
}

const isOldTikTok = (folder: string, account: string) => folder.toLowerCase().endsWith(oldTikTokFolder(account).toLowerCase());

/**
 * Whether a run asked its site for "alice_instagram", which is only the folder's name, and was told that nobody is called
 * that. A form that didn't know the account filled in the folder's name (1.2.22 and before), and the run then passed for
 * the truth. Someone can really be called that, so a run that got files, or failed in another way, always counts.
 */
export const askedForFolderName = ({ spec, counts, status, errorKind }: Run): boolean =>
  !spec.simulate && status === "failed" && errorKind === "notFound" && counts.saved === 0 && counts.skipped === 0 && asksForFolderName(spec);

const sameName = (a: string | undefined, b: string | undefined) => a !== undefined && a.toLowerCase() === b?.toLowerCase();

/** With the site's number for the account, where a run of the same username saw it or it was kept. */
function withKnown(source: AccountSource, runs: readonly Run[], remembered: AccountSource | undefined): AccountSource {
  const id = runs.find(({ spec }) => spec.accountId !== undefined && spec.site === source.site && sameName(spec.account, source.account))?.spec.accountId;
  const kept = remembered?.site === source.site && sameName(remembered.account, source.account) ? remembered : undefined;
  const number = id ?? kept?.id;
  return { ...source, ...(number === undefined ? {} : { id: number }), ...(remembered?.at === undefined ? {} : { at: remembered.at }) };
}

/** The account a folder is named after, or undefined when its name isn't one: grabberX adds to some and makes up others. */
function accountFromName(site: SiteId, folder: string): string | undefined {
  // "tiktok.com__alice", from when a TikTok account was a pasted link: grabberX's own name for it, so it says whose it is.
  const old = site === "tiktok" ? /^(?:m\.)?tiktok\.com__([A-Za-z0-9._]{1,24})$/i.exec(folder)?.[1] : undefined;
  if (old) return old;
  if (site === "url" || /^(x|instagram|tiktok|pixiv|reddit|bluesky)_posts$/.test(folder)) return undefined;
  // "alice_instagram" is Instagram's alice beside another alice, and "instagram.com_alice" a page's address.
  if (baseOfDisambiguated(folder, site) !== undefined) return undefined;
  if (siteDef(site).hosts.some((host) => folder.toLowerCase().startsWith(`${host}_`))) return undefined;
  const valid = validateAccount(site, folder);
  return valid.ok ? valid.account : undefined;
}

/**
 * Whose folder this is. Run history alone can't say: it is pruned, so an account that wasn't updated for a while has
 * no runs left, and a folder can hold another site's runs too.
 */
export function folderSource({ folder, runs, archive, active = [], remembered, shown, beside = false }: FolderEvidence): FolderSource {
  const all = runs.filter((run) => !isPostLinkRun(run.spec));
  const found = all.filter((run) => !askedForFolderName(run));
  // With nothing else to go by, such a name was typed by the person.
  const ofAccount = found.length > 0 || beside ? found : all;
  const real = ofAccount.filter((run) => !isPreview(run));
  const told = real.length > 0 ? real : ofAccount;
  // Runs of a folder that was deleted since, and runs that found nothing, left no files here.
  const left = (site: SiteId) => archive.sites.length === 0 || archive.other || archive.sites.includes(site);
  const fromRuns = [...new Set([...told].reverse().map((run) => siteOfSpec(run.spec)))].filter(left);
  const settled = remembered && siteOfSource(remembered);
  /** The user's own word on it, which only a later run changes. */
  const said = remembered?.account !== undefined ? remembered.at : undefined;
  // An archive that can't be read just now says nothing, and must not undo what was settled.
  const kept = settled && (archive.sites.length === 0 || said !== undefined) ? [settled] : [];
  const sites = [...new Set([...kept, ...fromRuns, ...active, ...archive.sites])];
  if (sites.length === 0) {
    if (shown) sites.push(shown);
    else return { sites, guessed: false };
  }

  const first = told.at(-1);
  const others: SiteId[] = archive.sites.filter((site) => site !== "x");
  let own: SiteId | undefined = sites[0];
  if (settled && sites.includes(settled)) own = settled;
  else if (own === "x" && first && others.length > 0 && isGuessedX(first, folder)) own = shown && others.includes(shown) ? shown : others[0];
  else if (fromRuns.length === 0 && active.length === 0 && shown && sites.includes(shown)) own = shown;
  if (!own) return { sites, guessed: false };
  const ordered = [own, ...sites.filter((site) => site !== own)];

  const ofOwn = told.filter((run) => siteOfSpec(run.spec) === own && (said === undefined || Date.parse(run.startedAt ?? "") > said));
  const spec = ofOwn[0]?.spec;
  if (spec) return { sites: ordered, source: withKnown({ site: spec.site, account: spec.account }, ofOwn, remembered), guessed: false };
  const base = own === "url" ? undefined : baseOfDisambiguated(folder, own);
  const isFolderName = (account: string) => base !== undefined && account.toLowerCase() === folder.toLowerCase();
  // What was kept may come from such a run, once that had left the history.
  if (remembered?.account !== undefined && settled === own && !(said === undefined && isFolderName(remembered.account) && !remembered.id && beside && found.length < all.length)) return { sites: ordered, source: remembered, guessed: false };
  // Its page was an "Other URL", whose address is not in the folder's name.
  const named = accountFromName(own, folder) ?? (base !== undefined && beside && validateAccount(own, base).ok ? base : undefined);
  const account = shown === "url" && own !== "url" && !(own === "tiktok" && named && isOldTikTok(folder, named)) ? undefined : named;
  const site = shown === "url" ? shown : own;
  return account === undefined
    ? { sites: ordered, source: { site }, guessed: false }
    : { sites: ordered, source: { site: own, account }, guessed: true };
}

/** The runs that say how `source` is downloaded. One that asked for the folder's name instead says nothing about it. */
export function runsOfSource(runs: readonly Run[], source: AccountSource | undefined): Run[] {
  if (!source) return [...runs];
  const site = siteOfSource(source);
  return runs.filter((run) => siteOfSpec(run.spec) === site && !isMistaken(run, source));
}

/** Whether a run's failure is about a name that isn't the account's. */
export const isMistaken = (run: Run, source: AccountSource | undefined): boolean =>
  source?.account !== undefined && run.spec.account.toLowerCase() !== source.account.toLowerCase() && askedForFolderName(run);
