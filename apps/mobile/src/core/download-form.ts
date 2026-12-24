/** The Download form's rules, the same as the web phone form's, kept apart from how it looks. */
import { parallelBlock } from "@grabberx/shared/lib/command";
import { formatBytes, formatRelative, truncateMiddle } from "@grabberx/shared/lib/format";
import { changedAdvancedKeys, datePresetRange } from "@grabberx/shared/lib/form-helpers";
import type { DatePreset } from "@grabberx/shared/lib/form-helpers";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import type { PhoneJob } from "../../modules/phone-downloads";
import type { Listing } from "./listing";
import { counted } from "./look";
import { oldFoldersOf } from "./phone-folder";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { isOnePostRun, isPostLinkRun, postFolderOf, readSharedLink } from "@grabberx/shared/lib/shared-link";
import type { SharedLink } from "@grabberx/shared/lib/shared-link";
import { disambiguatedFolderName, siteOfSpec } from "@grabberx/shared/lib/site-split";
import { FOLDER_PATTERN, folderNameFor, followLink, siteDef, validateAccount } from "@grabberx/shared/lib/sites";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import type { AccountHint, Advanced, Content, JobSpec, Layout, Settings, SiteId } from "@grabberx/shared/lib/spec";
import { contentFor, defaultContent, storiesOf, withContent } from "@grabberx/shared/lib/stories";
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
  const known = spec && (site === undefined || siteOfSpec(spec) === site) ? spec : old && (site === "tiktok" || site === "url") ? { site: "tiktok" as const, account: old } : { site: site ?? "x", account: folder };
  const named = folderNameFor({ site: known.site, account: known.account }).toLowerCase() === folder.toLowerCase();
  return { ...newForm(defaults, known.site), accountInput: known.account, folder: named ? "" : folder };
}

export function chooseSite(form: DownloadForm, site: SiteId): DownloadForm {
  return { ...form, link: null, spec: { ...form.spec, site } };
}

/** Fills the form from a link: its account where it names one, else the link itself as "Other URL". */
export function takeLink(form: DownloadForm, link: SharedLink): DownloadForm {
  return {
    ...form,
    link: link.post ? link : null,
    onlyPost: true,
    content: link.account?.content ?? form.content,
    accountInput: link.account?.input ?? link.post?.url ?? link.url,
    spec: { ...form.spec, site: link.account?.site ?? "url" },
  };
}

export function typeAccount(form: DownloadForm, raw: string): DownloadForm {
  const { site } = form.spec;
  // A paste arrives all at once; typing a link letter by letter must not switch sites halfway.
  const pasted = raw.length - form.accountInput.length > 1;
  const link = pasted && site !== "url" ? readSharedLink(raw) : null;
  if (link?.post) return takeLink(form, link);
  const followed = pasted ? followLink(site, raw) : null;
  if (followed) return { ...form, link: null, accountInput: followed.account, content: followed.content ?? form.content, spec: { ...form.spec, site: followed.site } };
  const parsed = site !== "url" && /[/.]/.test(raw) ? validateAccount(site, raw) : null;
  return { ...form, link: null, accountInput: parsed?.ok ? parsed.account : raw };
}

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
export function hintTarget(form: DownloadForm): { site: SiteId; account: string; folder?: string } | null {
  const { account } = readAccount(form);
  if (!account) return null;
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
  if (beforeFolder !== undefined) {
    folder = beforeFolder;
  } else if (!isPostLinkRun(specLike) && first.site && first.site !== targetSite) {
    const existingFolder = first.known?.folder ?? first.account?.folder ?? baseFolder;
    if (target.folder?.trim()) {
      return {
        kind: "invalid",
        message: `"${existingFolder}" already holds ${siteDef(first.site).label} downloads. Choose a different folder name in Options → Folder name.`,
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

/** The account behind a post, as a person would write it. */
export function accountName(link: SharedLink): string {
  const { site, input } = link.account!;
  const { prefix } = siteDef(site);
  return prefix === "@" || prefix === "u/" ? `${prefix}${input}` : input;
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

export function deriveForm(form: DownloadForm, hint: AccountHint | null, defaults: RunDefaults): DerivedForm {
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
  const target = post && !postId ? { site: "url" as const, account: post.post!.url } : { site: form.spec.site, account };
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
  const spec = singlePost ? whole : withContent(whole, content);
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
  if (hint?.kind === "reserved") return "Choose a different folder name in Options → Folder name";
  if (hint?.kind === "invalid") return hint.message;
  if (derived.folderError) return "Fix the folder name first";
  if (tooOldForStories && storiesOf(derived.spec).length > 0) return PC_TOO_OLD_FOR_STORIES;
  return derived.dateError ?? null;
}

export interface HintLine {
  text: string;
  tone: "quiet" | "warn" | "danger";
}

export function hintLine(hint: AccountHint | null, accountError: string | undefined, now: Date): HintLine | null {
  if (accountError) return { text: accountError, tone: "danger" };
  switch (hint?.kind) {
    case "exists": {
      const place = hint.collidedWith || isOldTikTok(hint.folder) ? ` in ${truncateMiddle(hint.folder, 32)}/` : "";
      return {
        text: `✓ On disk${place} · ${counted(hint.files, "file")} · ${formatBytes(hint.bytes)}${hint.lastRunAt ? ` · last run ${formatRelative(hint.lastRunAt, now)}` : ""}`,
        tone: "quiet",
      };
    }
    case "new":
      return {
        text: hint.collidedWith
          ? `${truncateMiddle(hint.collidedWith.folder, 24)}/ is ${siteDef(hint.collidedWith.site).label} · will create ${truncateMiddle(hint.folder, 32)}/`
          : `New account · will create ${truncateMiddle(hint.folder, 40)}/`,
        tone: "quiet",
      };
    case "reserved":
      return { text: `"${hint.folder}" is used by the app itself. Choose a different folder name in Options → Folder name.`, tone: "danger" };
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
