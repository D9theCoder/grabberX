/** Which folder a download on this phone goes to, so one file has one place on both, and one folder one site. */
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import { isPostLinkRun, postFolderOf, readSharedLink } from "@grabberx/shared/lib/shared-link";
import { disambiguatedFolderName, siteOfSpec } from "@grabberx/shared/lib/site-split";
import { folderNameFor, siteDef, siteForUrl } from "@grabberx/shared/lib/sites";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { JobSpec, SiteId } from "@grabberx/shared/lib/spec";
import { oldTikTokFolders } from "@grabberx/shared/lib/tiktok";
import type { PhoneFile, PhoneJob } from "../../modules/phone-downloads";

export interface PhoneFolders {
  /** The PC's accounts, as it last told them. */
  accounts: readonly PhoneAccount[];
  /** What this phone downloaded itself, which the PC may not have heard of yet. */
  files: readonly Pick<PhoneFile, "folder" | "site">[];
  jobs: readonly Pick<PhoneJob, "folder" | "spec">[];
}

interface Known {
  /** As the PC names it: Windows takes "Alice" and "alice" for one folder, the phone doesn't. */
  folder: string;
  site?: SiteId;
  layout?: JobSpec["layout"];
  /** Whose it is, where a download said so. */
  spec?: JobSpec;
}

/** The site a file of this phone was noted down with; a TikTok file from before TikTok was a site has its address there. */
export const siteOfFile = (site: string): SiteId => SITE_IDS.find((id) => id === site) ?? siteForUrl(`https://${site}/`)?.id ?? "url";

/**
 * The folder a TikTok account got while it was a pasted link, where a download of it, or of one of its posts, goes on when
 * it is there: one for each address its link can have. None for any other site, and for a folder the person chose.
 */
export function oldFoldersOf(spec: Pick<JobSpec, "site" | "account" | "folder">): string[] {
  if (siteOfSpec(spec) !== "tiktok") return [];
  const post = isPostLinkRun(spec) ? readSharedLink(spec.account) : null;
  const named = spec.folder?.trim();
  if (named && !(post && named === postFolderOf(post))) return [];
  const account = post ? post.account?.input : spec.site === "tiktok" ? spec.account : undefined;
  return account ? oldTikTokFolders(account) : [];
}

/** The account as the PC names it. */
export const accountOnPc = (accounts: readonly PhoneAccount[], folder: string) =>
  accounts.find((account) => account.folder.toLowerCase() === folder.toLowerCase());

function knownFolder({ accounts, files, jobs }: PhoneFolders, folder: string): Known | null {
  const key = folder.toLowerCase();
  const onPc = accountOnPc(accounts, folder);
  if (onPc?.spec) return { folder: onPc.folder, site: siteOfSpec(onPc.spec), layout: onPc.spec.layout, spec: onPc.spec };
  // The oldest download decides, as on the PC. `jobs` come newest first.
  const ofFolder = jobs.filter((entry) => entry.folder.toLowerCase() === key && !entry.spec.simulate && !isPostLinkRun(entry.spec));
  const job = ofFolder.at(-1);
  const file = job ? undefined : files.find((entry) => entry.folder.toLowerCase() === key);
  const site = job ? siteOfSpec(job.spec) : file && siteOfFile(file.site);
  if (!onPc && !site) return null;
  // It may have been given a new username since.
  const whose = job && (ofFolder.find(({ spec }) => siteOfSpec(spec) === site) ?? job).spec;
  return { folder: onPc?.folder ?? job?.folder ?? file!.folder, ...(site ? { site } : {}), ...(whose ? { spec: ofFolder.find(({ spec }) => spec.accountId !== undefined && sameAccount(spec, whose))?.spec ?? whose } : {}) };
}

const sameAccount = (a: Pick<JobSpec, "site" | "account">, b: Pick<JobSpec, "site" | "account">) =>
  a.site === b.site && a.account.toLowerCase() === b.account.toLowerCase();

/** The one folder that is on record as this account's, whatever it is called: it may have been renamed, or the account was. */
function homeOf(folders: PhoneFolders, wanted: Pick<JobSpec, "site" | "account">): Known | null {
  const names = new Set([
    ...folders.accounts.filter(({ spec }) => spec && sameAccount(spec, wanted)).map(({ folder }) => folder),
    ...folders.jobs.filter(({ spec }) => !spec.simulate && sameAccount(spec, wanted)).map(({ folder }) => accountOnPc(folders.accounts, folder)?.folder ?? folder),
  ]);
  const homes = [...names].map((name) => knownFolder(folders, name)).filter((known) => known?.spec && sameAccount(known.spec, wanted));
  return homes.length === 1 ? homes[0]! : null;
}

/**
 * The spec with the folder and layout the account has already. An account whose name another site's account took goes to
 * `<name>_<site>`, as the PC does it; a folder the person typed is refused instead.
 */
export function inKnownFolder(asked: JobSpec, folders: PhoneFolders): JobSpec {
  const link = isPostLinkRun(asked) ? readSharedLink(asked.account) : null;
  const spec = link && !asked.folder?.trim() ? { ...asked, folder: postFolderOf(link) } : asked;
  const folder = folderNameFor(spec);
  const known = knownFolder(folders, folder);
  const target = siteOfSpec(spec);
  const username = link ? link.account?.input : spec.site === "url" ? undefined : spec.account;
  const chosen = link ? folder !== postFolderOf(link) : Boolean(spec.folder?.trim());
  const wanted = username === undefined || chosen ? null : { site: target, account: username };
  /** On record as another account's of the same site. */
  const isOthers = (entry: Known | null) => wanted !== null && entry?.spec?.site === target && !sameAccount(entry.spec, wanted);
  const home = wanted && (known?.site !== target || isOthers(known)) ? homeOf(folders, wanted) : null;
  if (home) return numbered({ ...spec, folder: home.folder, ...(home.layout ? { layout: home.layout } : {}) }, home);
  const old = known?.site === target ? [] : oldFoldersOf(spec);
  const before = old.map((name) => knownFolder(folders, name)).find((entry) => entry?.site === "tiktok");
  if (before) return { ...spec, folder: before.folder, ...(before.layout ? { layout: before.layout } : {}) };
  if (!known) return spec;
  // One post's link names its account's folder by itself, so that is no choice of the person's.
  const post = isPostLinkRun(spec) ? readSharedLink(spec.account) : null;
  const typed = post ? folder !== postFolderOf(post) : Boolean(spec.folder?.trim());
  const other = known.site !== undefined && (known.site !== target || isOthers(known)) && !(post && (typed || !post.account)) ? known.site : null;
  if (other) {
    if (typed) {
      throw new Error(`"${known.folder}" already holds ${siteDef(other).label} downloads. Choose a different folder name in Options → Folder name.`);
    }
    const taken = new Set<string>([known.folder]);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = disambiguatedFolderName(folder, target, taken);
      const match = knownFolder(folders, candidate);
      if (!match?.site || (match.site === target && !isOthers(match))) return { ...spec, folder: match?.folder ?? candidate, ...(match?.layout ? { layout: match.layout } : {}) };
      taken.add(candidate);
    }
  }
  return numbered({ ...spec, ...(known.folder === folder ? {} : { folder: known.folder }), ...(known.layout ? { layout: known.layout } : {}) }, known);
}

/** With the site's number for the account, so a username that someone else has by now is noticed before anything is saved. */
const numbered = (spec: JobSpec, { spec: known }: Known): JobSpec =>
  known?.accountId !== undefined && spec.accountId === undefined && spec.site !== "url" && sameAccount(known, spec) ? { ...spec, accountId: known.accountId } : spec;

/** One post in the folder its account has already, or would get. */
export function inFolderOf(post: JobSpec, whose: Pick<JobSpec, "site" | "account">, folders: PhoneFolders): JobSpec {
  const { folder, layout } = inKnownFolder({ ...post, ...whose, folder: undefined }, folders);
  return { ...post, folder: folder ?? folderNameFor(whose), layout };
}
