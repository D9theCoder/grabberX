/** The Download form's rules, the same as the web phone form's, kept apart from how it looks. */
import { parallelBlock } from "@/lib/command";
import { formatBytes, formatCount, formatRelative, truncateMiddle } from "@/lib/format";
import { changedAdvancedKeys, datePresetRange } from "@/lib/form-helpers";
import type { DatePreset } from "@/lib/form-helpers";
import { PHONE_PERMISSION_LABEL } from "@/lib/mobile-actions";
import { FOLDER_PATTERN, folderNameFor, followLink, siteDef, validateAccount } from "@/lib/sites";
import { createDefaultSpec } from "@/lib/spec";
import type { AccountHint, Advanced, JobSpec, Layout, Settings, SiteId } from "@/lib/spec";
import { parseXPostUrl } from "@/lib/x-url";

export const CAUGHT_UP_AFTER = 20;

export type RunDefaults = Pick<Settings, "defaultMedia" | "cookies">;

export interface DownloadForm {
  spec: JobSpec;
  accountInput: string;
  /** Set when what was typed or pasted is one X post. */
  postId: string | null;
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
    postId: null,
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
    spec: {
      ...form.spec,
      media: media === previous.defaultMedia ? next.defaultMedia : media,
      advanced: { ...advanced, cookies: sameCookies ? { ...next.cookies } : advanced.cookies },
    },
  };
}

function xPostOf(raw: string) {
  const trimmed = raw.trim();
  return parseXPostUrl(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
}

export function chooseSite(form: DownloadForm, site: SiteId): DownloadForm {
  return { ...form, postId: null, spec: { ...form.spec, site } };
}

export function typeAccount(form: DownloadForm, raw: string): DownloadForm {
  const { site } = form.spec;
  // A paste arrives all at once; typing a link letter by letter must not switch sites halfway.
  const followed = raw.length - form.accountInput.length > 1 ? followLink(site, raw) : null;
  const postId = (followed?.site ?? site) === "x" ? (xPostOf(raw)?.postId ?? null) : null;
  if (followed) return { ...form, postId, accountInput: followed.account, spec: { ...form.spec, site: followed.site } };
  const parsed = site !== "url" && /[/.]/.test(raw) ? validateAccount(site, raw) : null;
  return { ...form, postId, accountInput: parsed?.ok ? parsed.account : raw };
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
  const singlePost = form.spec.site === "x" && form.postId !== null && form.onlyPost;
  const defaultCaughtUp = hint?.kind === "exists";
  const caughtUp = form.caughtUpChoice ?? defaultCaughtUp;
  const layout: Layout = hint && "resolvedLayout" in hint ? hint.resolvedLayout : { kind: "byType" };
  const blocked = parallelBlock({ ...form.spec, account, layout });
  const parallel = blocked === null ? form.spec.advanced.parallel : undefined;
  const spec: JobSpec = {
    ...form.spec,
    account,
    layout,
    ...(singlePost ? { postId: form.postId! } : {}),
    folder: badFolder ? undefined : folder || undefined,
    advanced: { ...form.spec.advanced, parallel, abortAfterSkipped: caughtUp && !singlePost ? CAUGHT_UP_AFTER : undefined },
  };
  const named = account || (form.spec.site === "url" ? "https://example.com/" : siteDef(form.spec.site).placeholder);
  return {
    account,
    accountError: error,
    folderError: badFolder,
    dateError: dateError(form),
    singlePost,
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

/** Why Download is off; null when it can be pressed. */
export function blockedReason(form: DownloadForm, derived: DerivedForm, hint: AccountHint | null, canDownload: boolean): string | null {
  if (!canDownload) return DOWNLOADS_OFF;
  if (!form.accountInput.trim()) return "Enter an account first";
  if (derived.accountError) return "Fix the account first";
  if (hint?.kind === "reserved") return "Choose a different folder name in Options → Folder name";
  if (derived.folderError) return "Fix the folder name first";
  return derived.dateError ?? null;
}

export interface HintLine {
  text: string;
  tone: "quiet" | "warn" | "danger";
}

export function hintLine(hint: AccountHint | null, accountError: string | undefined, now: Date): HintLine | null {
  if (accountError) return { text: accountError, tone: "danger" };
  switch (hint?.kind) {
    case "exists":
      return {
        text: `✓ On disk · ${formatCount(hint.files)} ${hint.files === 1 ? "file" : "files"} · ${formatBytes(hint.bytes)}${hint.lastRunAt ? ` · last run ${formatRelative(hint.lastRunAt, now)}` : ""}`,
        tone: "quiet",
      };
    case "new":
      return { text: `New account · will create ${truncateMiddle(hint.folder, 40)}/`, tone: "quiet" };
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
  const what = derived.singlePost ? `post ${derived.spec.postId} from ${derived.folderName}` : derived.folderName;
  return simulate ? `Queued a preview of ${what}.` : `Queued ${what}.`;
}
