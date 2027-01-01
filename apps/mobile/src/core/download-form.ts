/** The Download form's rules, the same as the web phone form's, kept apart from how it looks. */
import { parallelBlock } from "@grabberx/shared/lib/command";
import { formatRelative, truncateMiddle } from "@grabberx/shared/lib/format";
import { changedAdvancedKeys, datePresetRange } from "@grabberx/shared/lib/form-helpers";
import type { DatePreset } from "@grabberx/shared/lib/form-helpers";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import type { PhoneJob } from "../../modules/phone-downloads";
import type { Listing } from "./listing";
import { counted } from "./look";
import { oldFoldersOf } from "./phone-folder";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { isOnePostRun, isPostLinkRun, postFolderOf } from "@grabberx/shared/lib/shared-link";
import type { SharedLink } from "@grabberx/shared/lib/shared-link";
import { baseOfDisambiguated, disambiguatedFolderName, siteOfSpec, takenBy } from "@grabberx/shared/lib/site-split";
import { FOLDER_PATTERN, folderNameFor, siteDef, validateAccount } from "@grabberx/shared/lib/sites";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import type { AccountHint, Advanced, Content, JobSpec, Layout, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { contentFor, defaultContent, storiesOf, withContent } from "@grabberx/shared/lib/stories";
import { fieldOfLink, linkToOpen, readField, typedInto } from "@grabberx/shared/lib/typed-link";
import type { TakenField } from "@grabberx/shared/lib/typed-link";
import { linkedSpec, modernSpec } from "@grabberx/shared/lib/tiktok";

export const CAUGHT_UP_AFTER = 20;

export type RunDefaults = Pick<Settings, "defaultMedia" | "cookies"> & Partial<Pick<Settings, "storyUpdates">>;

export interface DownloadForm {
  spec: JobSpec;
  accountInput: string;
  /** As chosen: a site that has none of it leaves it out, and going back to one that does brings it back. */
  content: Content[];
  /** Set when what was pasted or shared is one post's link. */
  link: SharedLink | null;
  onlyPost: boolean;
  datePreset: DatePreset;
  folder: string;
  /** Null follows the default: on for an account already on disk. */
  caughtUpChoice: boolean | null;
}

export function newForm(defaults: RunDefaults, site: SiteId = "x"): DownloadForm {
  return {
    spec: { ...createDefaultSpec(defaults), site },
    accountInput: "",
    content: defaultContent(defaults.storyUpdates),
    link: null,
    onlyPost: true,
    datePreset: "all",
    folder: "",
    caughtUpChoice: null,
  };
}

/** Takes the PC's new defaults into every field still at the old ones, and leaves what was changed by hand. */
export function adoptDefaults(form: DownloadForm, previous: RunDefaults, next: RunDefaults): DownloadForm {
  const { media, advanced } = form.spec;
  const sameCookies = advanced.cookies.browser === previous.cookies.browser && advanced.cookies.profile === previous.cookies.profile;
  return {
    ...form,
    content: form.content.join() === defaultContent(previous.storyUpdates).join() ? defaultContent(next.storyUpdates) : form.content,
    spec: {
      ...form.spec,
      media: media === previous.defaultMedia ? next.defaultMedia : media,
      advanced: { ...advanced, cookies: sameCookies ? { ...next.cookies } : advanced.cookies },
    },
  };
}

/** The folder of an account from when TikTok was a pasted link (ADR-46). */
const OLD_TIKTOK = /^(?:m\.)?tiktok\.com__(.+)$/i;
const isOldTikTok = (folder: string) => OLD_TIKTOK.test(folder);

/** The form for an account of the library. One whose folder isn't named after it keeps its account and its place. */
export function formOfAccount(defaults: RunDefaults, folder: string, site: SiteId | undefined, specs: readonly JobSpec[]): DownloadForm {
  const spec = specs.map(modernSpec).find((entry) => !isOnePostRun(entry));
  const old = OLD_TIKTOK.exec(folder)?.[1];
  const known = spec && (site === undefined || siteOfSpec(spec) === site) ? spec : old && (site === "tiktok" || site === "url") ? { site: "tiktok" as const, account: old } : { site: site ?? "x", account: baseOfDisambiguated(folder, site ?? "x") ?? folder };
  const named = folderNameFor({ site: known.site, account: known.account }).toLowerCase() === folder.toLowerCase();
  return { ...newForm(defaults, known.site), accountInput: known.account, folder: named ? "" : folder };
}

export function chooseSite(form: DownloadForm, site: SiteId): DownloadForm {
  return { ...form, link: null, spec: { ...form.spec, site } };
}

const intoForm = (form: DownloadForm, { site, input, link, content }: TakenField): DownloadForm => ({
  ...form,
  link,
  onlyPost: link ? true : form.onlyPost,
  content: content ?? form.content,
  accountInput: input,
  spec: { ...form.spec, site },
});

/** Fills the form from a link: its account where it names one, else the link itself as "Other URL". */
export const takeLink = (form: DownloadForm, link: SharedLink): DownloadForm => intoForm(form, fieldOfLink(link));

export const typeAccount = (form: DownloadForm, raw: string): DownloadForm => intoForm(form, typedInto(form.spec.site, form.accountInput, raw));

/** The form as it is meant: a post's link typed by hand is one as much as a pasted one. */
export function readForm(form: DownloadForm): DownloadForm {
  const { site, input, link } = readField({ site: form.spec.site, input: form.accountInput, link: form.link });
  return link === form.link ? form : { ...form, link, accountInput: input, spec: { ...form.spec, site } };
}

/** The link the form still has to ask its site about: a share link, or a post's that names no account. */
export const linkToOpenOf = (form: DownloadForm): ReturnType<typeof linkToOpen> => linkToOpen({ site: form.spec.site, input: form.accountInput, link: form.link });

/** The form once a site said what `url` is of. As it was when the field holds something else by now. */
export const openInForm = (form: DownloadForm, url: string, link: SharedLink): DownloadForm => {
  if (linkToOpenOf(readForm(form))?.url !== url) return form;
  // Found or not, whose post it is has been asked: a switch turned off meanwhile stays off.
  return { ...takeLink(form, link), onlyPost: form.onlyPost };
};

/** The post this run is of, when it is of one post and not of the account behind it. */
function postRun(form: DownloadForm): SharedLink | null {
  const { link } = form;
  return link?.post && (form.onlyPost || !link.account) ? link : null;
}

/** An X post with its handle is asked for by id; any other post by its own address. */
function byId(form: DownloadForm, link: SharedLink): string | null {
  return form.spec.site === "x" ? (link.post?.id ?? null) : null;
}

/** What to ask the PC about: the run's account and folder, which for one post's address are not what the field shows. */
export function hintTarget(typed: DownloadForm): { site: SiteId; account: string; folder?: string } | null {
  const form = readForm(typed);
  const { account } = readAccount(form);
  // Nobody knows yet whose album a share link is for.
  if (!account || linkToOpenOf(form)?.share) return null;
  const folder = form.folder.trim() || undefined;
  const post = postRun(form);
  if (post && !byId(form, post)) return { site: "url", account: post.post!.url, folder: folder ?? postFolderOf(post) };
  return { site: form.spec.site, account, folder };
}

/** What this phone knows about the form's account without asking the PC: what the library lists, and its own runs. */
export function phoneHint(
  target: { site: SiteId; account: string; folder?: string } | null,
  listing: Listing | null,
  accounts: readonly PhoneAccount[],
  jobs: readonly Pick<PhoneJob, "folder" | "status">[],
): AccountHint | null {
  if (!target) return null;
  const specLike = { ...createDefaultSpec({ defaultMedia: "all", cookies: { browser: "none" } }), ...target };
  const baseFolder = folderNameFor(specLike);
  const targetSite = siteOfSpec(specLike);
  const findSite = (name: string): { known?: Listing["accounts"][number]; account?: PhoneAccount; site?: SiteId } => {
    const low = name.toLowerCase();
    const known = listing?.accounts.find((entry) => entry.folder.toLowerCase() === low);
    const account = accounts.find((entry) => entry.folder.toLowerCase() === low);
    const site = account?.spec ? siteOfSpec(account.spec) : known?.site;
    return { known, account, site };
  };

  let folder = baseFolder;
  let collidedWith: { folder: string; site: SiteId } | undefined;
  const first = findSite(baseFolder);
  const old = first.site === targetSite ? [] : oldFoldersOf(specLike);
  const before = old.map(findSite).find(({ known, account, site }) => (known ?? account) && (site === "tiktok" || site === "url"));
  const beforeFolder = before && (before.known?.folder ?? before.account?.folder);
  // The account's own album, where it isn't called what the account is.
  const home = target.folder?.trim() || first.site === targetSite ? [] : accounts.filter(({ spec }) => spec?.site === target.site && target.site !== "url" && spec.account.toLowerCase() === target.account.toLowerCase());
  if (home.length === 1) {
    folder = home[0]!.folder;
  } else if (beforeFolder !== undefined) {
    folder = beforeFolder;
  } else if (!isPostLinkRun(specLike) && first.site && first.site !== targetSite) {
    const existingFolder = first.known?.folder ?? first.account?.folder ?? baseFolder;
    if (target.folder?.trim()) {
      return {
        kind: "invalid",
        message: `"${existingFolder}" already holds ${siteDef(first.site).label} downloads. Choose a different folder name in More options.`,
      };
    }
    const taken = new Set<string>([existingFolder]);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = disambiguatedFolderName(baseFolder, targetSite, taken);
      const check = findSite(candidate);
      if (!check.site || check.site === targetSite) {
        folder = check.known?.folder ?? check.account?.folder ?? candidate;
        collidedWith = { folder: existingFolder, site: first.site };
        break;
      }
      taken.add(candidate);
    }
  }

  const same = (entry: { folder: string }) => entry.folder.toLowerCase() === folder.toLowerCase();
  const layout = accounts.find(same)?.spec?.layout ?? { kind: "byType" as const };
  if (jobs.some((job) => same(job) && isActiveStatus(job.status))) return { kind: "active", runId: "", resolvedLayout: layout };
  const known = listing?.accounts.find(same);
  if (!known) return { kind: "new", folder, resolvedLayout: layout, ...(collidedWith ? { collidedWith } : {}) };
  return {
    kind: "exists",
    folder: known.folder,
    files: known.imageCount + known.videoCount,
    bytes: known.totalBytes,
    ...(known.lastRunAt ? { lastRunAt: known.lastRunAt } : {}),
    layout: known.layout,
    resolvedLayout: layout,
    ...(collidedWith ? { collidedWith } : {}),
  };
}

export function chooseDates(form: DownloadForm, preset: DatePreset, today: Date): DownloadForm {
  if (preset === "custom") return { ...form, datePreset: preset };
  const spec = { ...form.spec, dateFrom: undefined, dateTo: undefined, ...datePresetRange(preset, today) };
  return { ...form, datePreset: preset, spec };
}

export function changeAdvanced(form: DownloadForm, patch: Partial<Advanced>): DownloadForm {
  return { ...form, spec: { ...form.spec, advanced: { ...form.spec.advanced, ...patch } } };
}

/** What the account field holds, before the PC has said anything about it. */
export function readAccount(form: DownloadForm): { account: string; error?: string } {
  if (!form.accountInput.trim()) return { account: "" };
  const share = linkToOpenOf(form);
  if (share?.share) return { account: share.url };
  const result = validateAccount(form.spec.site, form.accountInput);
  return result.ok ? { account: result.account } : { account: "", error: result.message };
}

export function folderError(folder: string): string | undefined {
  const trimmed = folder.trim();
  return trimmed && (!FOLDER_PATTERN.test(trimmed) || trimmed.endsWith("."))
    ? "Use 1–64 letters, numbers, dots, dashes or _."
    : undefined;
}

export function dateError(form: DownloadForm): string | undefined {
  const { dateFrom, dateTo } = form.spec;
  if (form.datePreset !== "custom") return undefined;
  const wrong = [dateFrom, dateTo].some((date) => date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date));
  if (wrong) return "Use dates like 2025-10-31.";
  return dateFrom && dateTo && dateFrom > dateTo ? "Start date is after end date." : undefined;
}

export interface DerivedForm {
  account: string;
  accountError?: string;
  folderError?: string;
  dateError?: string;
  singlePost: boolean;
  /** What of the account it takes, where its site has it. */
  content: Content[];
  caughtUp: boolean;
  caughtUpChanged: boolean;
  /** Why this run can't download in parallel; null when it can. */
  parallelBlock: string | null;
  /** The folder the files will land in. */
  folderName: string;
  /** How many settings under Options differ from their defaults. */
  changed: number;
  /** What the PC is asked to run, apart from `simulate`. */
  spec: JobSpec;
}

export function deriveForm(typed: DownloadForm, hint: AccountHint | null, defaults: RunDefaults): DerivedForm {
  const form = readForm(typed);
  const unopened = linkToOpenOf(form)?.share === true;
  const { account, error } = readAccount(form);
  const badFolder = folderError(form.folder);
  const folder = form.folder.trim();
  const post = postRun(form);
  const singlePost = post !== null;
  const postId = post ? byId(form, post) : null;
  const defaultCaughtUp = hint?.kind === "exists";
  const caughtUp = form.caughtUpChoice ?? defaultCaughtUp;
  const layout: Layout = hint && "resolvedLayout" in hint ? hint.resolvedLayout : { kind: "byType" };
  const blocked = parallelBlock({ ...form.spec, account, layout });
  const parallel = blocked === null && !singlePost ? form.spec.advanced.parallel : undefined;
  // Until a share link is open it is a page like any other. Whoever starts the download opens it first.
  const target = unopened ? { site: "url" as const, account } : post && !postId ? { site: "url" as const, account: post.post!.url } : { site: form.spec.site, account };
  const resolvedHintFolder =
    !folder && (hint?.kind === "new" || hint?.kind === "exists") && (hint.collidedWith || isOldTikTok(hint.folder)) ? hint.folder : undefined;
  const whole: JobSpec = {
    ...form.spec,
    ...target,
    layout,
    ...(postId ? { postId } : {}),
    // One post's address says nothing about where it belongs, so its folder is named for the account or the site.
    folder: badFolder ? undefined : folder || resolvedHintFolder || (post && !postId ? postFolderOf(post) : undefined),
    advanced: { ...form.spec.advanced, parallel, abortAfterSkipped: caughtUp && !singlePost ? CAUGHT_UP_AFTER : undefined },
  };
  const content = contentFor(form.spec.site, form.content);
  const spec = singlePost || unopened ? whole : withContent(whole, content);
  const named = account || (form.spec.site === "url" ? "https://example.com/" : siteDef(form.spec.site).placeholder);
  return {
    account,
    accountError: error,
    folderError: badFolder,
    dateError: dateError(form),
    singlePost,
    content,
    caughtUp,
    caughtUpChanged: caughtUp !== defaultCaughtUp,
    parallelBlock: blocked,
    folderName: folderNameFor({ ...spec, account: named }),
    changed:
      changedAdvancedKeys({ ...form.spec.advanced, parallel }, defaults.cookies).length +
      (folder ? 1 : 0) +
      (caughtUp !== defaultCaughtUp ? 1 : 0),
    spec,
  };
}

export const DOWNLOADS_OFF = "Downloads are off for this phone";
/** Said once, where the form would be; the screen never repeats it. */
export const DOWNLOADS_OFF_HOW = `On the PC, open Settings → Phones, choose this phone and turn on "${PHONE_PERMISSION_LABEL.canDownload}".`;

export const PC_TOO_OLD_FOR_STORIES = "Update grabberX on the PC to download stories";

/** A run as a PC from before TikTok was a site takes it: by the profile's address, into the folder that PC gives it. */
export function specForOldPc<T extends Pick<JobSpec, "site" | "account" | "folder">>(spec: T): T {
  if (isPostLinkRun(spec)) return { ...spec, folder: oldFoldersOf(spec)[0] ?? spec.folder };
  const linked = linkedSpec(spec);
  return linked === spec || spec.folder ? linked : { ...linked, folder: undefined };
}

/** Why Download is off; null when it can be pressed. */
export function blockedReason(form: DownloadForm, derived: DerivedForm, hint: AccountHint | null, canDownload: boolean, tooOldForStories = false): string | null {
  if (!canDownload) return DOWNLOADS_OFF;
  if (!form.accountInput.trim()) return "Enter an account first";
  if (derived.accountError) return "Fix the account first";
  if (hint?.kind === "reserved") return "Choose a different folder name in More options";
  if (hint?.kind === "invalid") return hint.message;
  if (derived.folderError) return "Fix the folder name first";
  if (tooOldForStories && storiesOf(derived.spec).length > 0) return PC_TOO_OLD_FOR_STORIES;
  return derived.dateError ?? null;
}

export interface HintLine {
  text: string;
  tone: "quiet" | "warn" | "danger";
}

/** What the PC says comes after the typing has stopped, so it has to fit the one line the form keeps for it: two would push the form down. */
export function hintLine(hint: AccountHint | null, accountError: string | undefined, now: Date): HintLine | null {
  if (accountError) return { text: accountError, tone: "danger" };
  switch (hint?.kind) {
    case "exists": {
      const elsewhere = hint.collidedWith || isOldTikTok(hint.folder);
      const files = counted(hint.files, "file");
      const ran = hint.lastRunAt ? ` · last run ${formatRelative(hint.lastRunAt, now)}` : "";
      return {
        text: elsewhere ? `✓ On disk in ${truncateMiddle(hint.folder, 22)}/ · ${files}` : `✓ On disk · ${files}${ran}`,
        tone: "quiet",
      };
    }
    case "new":
      return {
        text: hint.collidedWith
          ? `${truncateMiddle(hint.collidedWith.folder, 8)}/ is ${baseOfDisambiguated(hint.folder, hint.collidedWith.site) === undefined ? takenBy(hint.collidedWith, hint.folder) : "taken"} · will create ${truncateMiddle(hint.folder, 17)}/`
          : `New account · will create ${truncateMiddle(hint.folder, 24)}/`,
        tone: "quiet",
      };
    case "reserved":
      return { text: `"${hint.folder}" is a reserved name. Change it in More options.`, tone: "danger" };
    case "active":
      return { text: "A run for this account is in progress.", tone: "warn" };
    case "invalid":
      return { text: hint.message, tone: "danger" };
    default:
      return null;
  }
}

export function queuedMessage(derived: DerivedForm, simulate: boolean): string {
  let what = derived.folderName;
  if (derived.singlePost) what = derived.spec.postId ? `post ${derived.spec.postId} from ${what}` : `one post into ${what}/`;
  return simulate ? `Queued a preview of ${what}.` : `Queued ${what}.`;
}
